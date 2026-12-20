// ---------------------------------------------------------------------------
// ONE place to edit for a new farm running this app as its own deployment.
// Nothing else in app.js needs to change — every Firestore read/write in the
// app reaches your farm's data through FARM_CONFIG.id below.
//
// This does NOT make the app multi-tenant (several farms sharing one
// deployment) — each farm still runs its own copy, in its own Firebase
// project, with its own M-Pesa credentials (see SETUP-MPESA.md / SETUP-B2C.md)
// and its own value here. That's the "template" model: see
// HOW-TO-DEPLOY-FOR-A-NEW-FARM.md for the full checklist.
// ---------------------------------------------------------------------------
window.FARM_CONFIG = {
  // Firestore document id for this farm's data, under the "farms" and
  // "finance" collections (farms/<id>, finance/<id>). Any short, lowercase,
  // no-spaces slug works — it's never shown to anyone, just used as a
  // database key. Changing this on an EXISTING deployment points the app at
  // a different (likely empty) document, so only change it before first
  // use, or if you deliberately mean to start fresh.
  id: 'kenokip',

  // Shown in the browser tab title and the app's "brand" header. The About
  // page's story, mission, and vision are separate — edit those from
  // Settings → About inside the app itself once signed in as the
  // administrator, not here.
  name: 'Kenokip Farm',

  // ONLY set on a farm that was sold and installed through the
  // Installation Orders system (see HOW-TO-SELL-INSTALLATIONS.md) — the
  // key Kenokip Farm's order-admin page generates once that farm's
  // installation fee is paid in full. Leave this `null` for Kenokip Farm
  // itself, and for any deployment you never want locked to a payment —
  // app.js treats a `null` licenseKey as "never check, never lock,"
  // so this is always safe to leave alone.
  licenseKey: null,

  // App Check: proves requests come from this real app and not from a
  // script using the (public) web API key. Paste the reCAPTCHA Enterprise
  // SITE key here (Firebase Console → App Check → Apps → register the web
  // app). It is not a secret. Leave null and App Check stays off. Turning
  // it on only REPORTS at first; nothing is blocked until "Enforce" is
  // pressed in the console — see docs/APP-CHECK-AND-API-KEY.md.
  appCheckSiteKey: null,

  // Test copy (staging). A second Firebase project with made-up data, so
  // changes can be tried without touching the real farm. When the page is
  // opened from one of `hosts` (or a Netlify preview / branch address),
  // the app uses `firebase` below instead of the real project. Leave
  // `firebase` null until the test project exists — see
  // docs/setup/SETUP-STAGING.md. Never put the real project's config here.
  staging: {
    hosts: ['staging--kenokipfarm.netlify.app'],
    // The test project's web config. Not secret: like the real one, it only
    // names the project; sign-in and the security rules protect the data.
    firebase: {
      apiKey: 'AIzaSyCYowtxwQxfV2_i6x9fRXH29ZHw6EK0t-Q',
      authDomain: 'kenokip-farm-staging-5c97d.firebaseapp.com',
      projectId: 'kenokip-farm-staging-5c97d',
      storageBucket: 'kenokip-farm-staging-5c97d.firebasestorage.app',
      messagingSenderId: '887210769024',
      appId: '1:887210769024:web:fe7b094a47bd5478624465'
    },
    appCheckSiteKey: '6LfrfkwuAAAAAK82TNX_JSFDGQWzcnYG3GVQaDO5'  // the test project's own reCAPTCHA Enterprise site key (public; staging only)
  }
};
