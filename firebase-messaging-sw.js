// Default Firebase Cloud Messaging service worker.
//
// Why this file exists: in a browser where this site may show notifications,
// Firebase adds a push token to every server call (httpsCallable). To get
// that token it registers this file, at its fixed name, under the scope
// /firebase-cloud-messaging-push-scope. Without the file the registration
// gets a 404, and in Firebase 10.14.1's prebuilt functions script that error
// escapes the try/catch meant to ignore it (the `await` is missing there),
// so EVERY call failed with "messaging/failed-service-worker-registration",
// including the 2-step sign-in check. Serving this file lets the token
// lookup succeed.
//
// It only shows background push notifications, like the block in sw.js.
// It does not cache anything and does not control any app page: its scope
// is Firebase's own push path. The config below is the same public web
// config as in sw.js and app.js (not a secret).
try{
  importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
  importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');
  firebase.initializeApp({
    apiKey: "AIzaSyAEsReYhd4No6-_-TxmzLaTZef9J8cTFe4",
    authDomain: "kenokip-farm.firebaseapp.com",
    projectId: "kenokip-farm",
    storageBucket: "kenokip-farm.firebasestorage.app",
    messagingSenderId: "386891888391",
    appId: "1:386891888391:web:d038b1fde6e4f223ff37a2"
  });
  firebase.messaging().onBackgroundMessage(function(payload){
    var n = payload.notification || {};
    self.registration.showNotification(n.title || 'Kenokip Farm', {
      body: n.body || '',
      icon: './brand/pwa-192x192.png',
      badge: './brand/favicon-32x32.png',
      tag: 'kenokip-push-' + Date.now(),
      requireInteraction: true
    });
  });
}catch(e){ /* best-effort: the file still exists, which is what the page needs */ }
self.addEventListener('install', function(){ self.skipWaiting(); });
self.addEventListener('activate', function(ev){ ev.waitUntil(self.clients.claim()); });
