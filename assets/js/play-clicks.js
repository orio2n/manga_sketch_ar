/*
 * Counts the clicks on the links to Google Play (api/clicks.mjs, total shown on /c/). Sends nothing about the visitor.
 */
(function () {
  "use strict";

  function count(event) {
    // auxclick also fires for the right button: only the middle one opens the link.
    if (event.type === "auxclick" && event.button !== 1) return;
    var link = event.target.closest && event.target.closest('a[href^="https://play.google.com/store/apps/"]');
    // A beacon is still sent when the page is left for the Play Store app.
    if (link && navigator.sendBeacon) navigator.sendBeacon("/api/clicks/");
  }

  document.addEventListener("click", count);
  document.addEventListener("auxclick", count);
})();
