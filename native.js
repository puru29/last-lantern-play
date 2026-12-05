/* Last Lantern app shell: everything the phone app adds on top of the web game.
   - keeps the save safe (iOS can wipe web storage; this mirrors it into app storage)
   - real purchases (App Store / Google Play) through cordova-plugin-purchase
   - real rewarded ads (AdMob) with Apple's tracking prompt and the EU consent form
   - hides the status bar and the splash screen
   In a normal browser none of this runs: the game boots straight away with its stand-ins. */
(function () {
  'use strict';

  // ---- Settings to fill in before release -------------------------------------------------
  // AdMob ad unit ids. These are Google's public TEST ids: they always show test ads.
  // Replace with the rewarded ad unit ids from your AdMob account, then set ADS_TESTING to false.
  var ADS_TESTING = true;
  var AD_UNIT = {
    ios: 'ca-app-pub-3940256099942544/1712485313',
    android: 'ca-app-pub-3940256099942544/5224354917'
  };
  // Store product ids. Create products with exactly these ids in App Store Connect / Play Console.
  var PRODUCTS = [
    { id: 'vip_pass', type: 'non-consumable' },
    { id: 'lantern_sun', type: 'non-consumable' },
    { id: 'lantern_eclipse', type: 'non-consumable' },
    { id: 'gems_80', type: 'consumable' },
    { id: 'gems_450', type: 'consumable' },
    { id: 'gems_1000', type: 'consumable' }
  ];
  // -----------------------------------------------------------------------------------------

  var Cap = window.Capacitor;
  var native = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
  var platform = native ? Cap.getPlatform() : 'web';

  function boot() {
    if (boot.done) return; boot.done = true;
    var held = Array.prototype.slice.call(document.querySelectorAll('script[type="text/ll-boot"]'));
    held.forEach(function (old) {
      var s = document.createElement('script');
      s.textContent = old.textContent;
      old.parentNode.replaceChild(s, old); // inline scripts run right away, in order
    });
    if (native) afterBoot();
  }

  if (!native) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
    return;
  }

  var P = function (name) { return Cap.registerPlugin(name); };
  var Preferences = P('Preferences'), StatusBar = P('StatusBar'), SplashScreen = P('SplashScreen'), AdMob = P('AdMob');

  // ---- Save: mirror every 'll-' key of localStorage into Preferences ------------------------
  var SAVE_KEY = 'll-save';
  var ls = window.localStorage, setItem = Storage.prototype.setItem, removeItem = Storage.prototype.removeItem;
  var flushT = null;
  function snapshot() {
    var o = {};
    for (var i = 0; i < ls.length; i++) { var k = ls.key(i); if (k && k.indexOf('ll-') === 0) o[k] = ls.getItem(k); }
    return o;
  }
  var restored = false; // never write before the old save is read back, or an empty save could win
  function flush() { if (!restored) return Promise.resolve(); clearTimeout(flushT); flushT = null; return Preferences.set({ key: SAVE_KEY, value: JSON.stringify({ t: Date.now(), d: snapshot() }) }).catch(function () {}); }
  function later() { if (!flushT) flushT = setTimeout(flush, 400); }
  Storage.prototype.setItem = function (k, v) { setItem.call(this, k, v); if (this === ls && String(k).indexOf('ll-') === 0) later(); };
  Storage.prototype.removeItem = function (k) { removeItem.call(this, k); if (this === ls && String(k).indexOf('ll-') === 0) later(); };
  document.addEventListener('visibilitychange', function () { if (document.hidden) flush(); });
  window.addEventListener('pagehide', flush);

  function restore() {
    return Preferences.get({ key: SAVE_KEY }).then(function (r) {
      if (!r || !r.value) return;
      var saved = JSON.parse(r.value).d || {};
      // web storage is written first, so it is never older; only fill in keys iOS wiped
      Object.keys(saved).forEach(function (k) { if (ls.getItem(k) === null) setItem.call(ls, k, saved[k]); });
    }).catch(function () {}).then(function () { restored = true; });
  }

  StatusBar.hide().catch(function () {});
  var guard = setTimeout(boot, 2500); // never hang on a black screen
  function start() { restore().then(function () { clearTimeout(guard); boot(); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  function afterBoot() {
    flush();
    setTimeout(function () { SplashScreen.hide({ fadeOutDuration: 300 }).catch(function () {}); }, 250);
    initStore();
  }

  function tip(t) { try { if (typeof window.__llTip === 'function') window.__llTip(t); } catch (e) {} }
  function grant(id) { try { if (typeof window.__llGrant === 'function') window.__llGrant(id); } catch (e) {} }

  // ---- Purchases -----------------------------------------------------------------------------
  var store = null;
  function initStore() {
    function go() {
      if (!window.CdvPurchase) return;
      var C = window.CdvPurchase; store = C.store;
      var plat = platform === 'ios' ? C.Platform.APPLE_APPSTORE : C.Platform.GOOGLE_PLAY;
      store.register(PRODUCTS.map(function (p) {
        return { id: p.id, platform: plat, type: p.type === 'consumable' ? C.ProductType.CONSUMABLE : C.ProductType.NON_CONSUMABLE };
      }));
      store.when()
        .approved(function (tx) { tx.products.forEach(function (p) { grant(p.id); }); tx.finish(); })
        .productUpdated(function () { if (LLN.onPrices) LLN.onPrices(); });
      store.initialize([plat]).then(function () {
        PRODUCTS.forEach(function (p) { if (p.type !== 'consumable' && store.owned(p.id)) grant(p.id); });
      });
    }
    if (window.CdvPurchase) go(); else document.addEventListener('deviceready', go, false);
  }

  // ---- Rewarded ads --------------------------------------------------------------------------
  var adsReady = null, adLoaded = false;
  function setupAds() {
    if (adsReady) return adsReady;
    adsReady = AdMob.initialize({ initializeForTesting: ADS_TESTING })
      .then(function () { return platform === 'ios' ? AdMob.trackingAuthorizationStatus() : { status: 'authorized' }; })
      .then(function (s) { if (s && s.status === 'notDetermined') return AdMob.requestTrackingAuthorization(); })
      .then(function () { return AdMob.requestConsentInfo(); })
      .then(function (c) { if (c && c.isConsentFormAvailable && c.status === 'REQUIRED') return AdMob.showConsentForm(); })
      .catch(function () {});
    return adsReady;
  }
  function prepare() {
    return AdMob.prepareRewardVideoAd({ adId: AD_UNIT[platform], isTesting: ADS_TESTING }).then(function () { adLoaded = true; });
  }
  var veil = null;
  function wait(on) {
    if (!veil) {
      veil = document.createElement('div');
      veil.style.cssText = 'position:fixed;inset:0;z-index:50;display:flex;align-items:center;justify-content:center;background:rgba(5,3,10,.85)';
      veil.innerHTML = '<div style="width:18px;height:18px;border-radius:50%;background:#ffc35a;box-shadow:0 0 24px 8px rgba(255,180,80,.6);animation:llw 1s ease-in-out infinite alternate"></div><style>@keyframes llw{from{opacity:.3;transform:scale(.7)}to{opacity:1;transform:scale(1.2)}}</style>';
    }
    if (on) document.body.appendChild(veil); else if (veil.parentNode) veil.parentNode.removeChild(veil);
  }
  function showAd() {
    wait(true);
    return setupAds()
      .then(function () { return adLoaded ? null : prepare(); })
      .then(function () {
        return new Promise(function (resolve) {
          var earned = false, hs = [], done = false;
          function finish() { if (done) return; done = true; hs.forEach(function (h) { h.then(function (x) { x.remove(); }); }); adLoaded = false; wait(false); resolve(earned); prepare().catch(function () {}); }
          hs.push(AdMob.addListener('onRewardedVideoAdReward', function () { earned = true; }));
          hs.push(AdMob.addListener('onRewardedVideoAdDismissed', finish));
          hs.push(AdMob.addListener('onRewardedVideoAdFailedToShow', finish));
          AdMob.showRewardVideoAd().then(function (r) { if (r && r.amount) earned = true; }).catch(finish);
        });
      })
      .catch(function () { wait(false); adLoaded = false; return false; });
  }

  // ---- What the game sees --------------------------------------------------------------------
  var LLN = window.LLApp = {
    platform: platform,
    price: function (id) { var p = store && store.get(id); return p && p.pricing ? p.pricing.price : null; },
    buy: function (id) {
      var p = store && store.get(id), offer = p && p.getOffer();
      if (!offer) { tip('Store not ready, try again'); return; }
      offer.order().then(function (err) {
        if (err && err.code !== window.CdvPurchase.ErrorCode.PAYMENT_CANCELLED) tip('Purchase did not go through');
      });
    },
    restore: function () {
      if (!store) return Promise.resolve();
      return store.restorePurchases().then(function () {
        PRODUCTS.forEach(function (p) { if (p.type !== 'consumable' && store.owned(p.id)) grant(p.id); });
      });
    },
    ad: showAd
  };
})();
