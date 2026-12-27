(() => {
  "use strict";
  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== "workpulse-meet") return;
    if (event.data.code) console.warn(`[workpulse] ${event.data.code}`);
    const api = typeof browser !== "undefined" ? browser : chrome;
    Promise.resolve(api.runtime.sendMessage({
      type: "meet-stats",
      audioSending: event.data.audioSending === true,
      videoSending: event.data.videoSending === true,
      measuredAt: event.data.measuredAt
    })).catch(error => console.warn("[workpulse] meet_bridge_failed", error));
  });
})();
