// content/snip.js — the Alt+S region snip (Zero-OCR vision translate): the drag mask, the tab capture and the crop.
// Loaded as a content script before content.js. It only defines a factory on globalThis.BiliContent.snip: nothing
// here touches the page, registers a listener or calls a chrome API until content.js calls create(ctx).
(function (root) {
  "use strict";

  const MAX_SNIP_EDGE_PX = 1440;

  /**
   * ctx (everything the snip needs from content.js):
   *   tr(key)                      the UI string for the current language
   *   SNIP_MASK_ID                 the id of the mask element
   *   hideAll()                    close the translation / study panels
   *   showResult(res, anchor)      show a (failed) result under the anchor
   *   triggerImageTranslate(dataUrl, anchor)   start the streaming image translation
   * Returns { startRegionSnip, cancelRegionSnip }.
   */
  function create(ctx) {
    const { tr, fromReader, SNIP_MASK_ID, hideAll, showResult, triggerImageTranslate } = ctx;

    let snipMask = null;

    function downscaleCanvasDims(w, h) {
      const maxEdge = Math.max(w, h);
      if (maxEdge <= MAX_SNIP_EDGE_PX) return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) };
      const ratio = MAX_SNIP_EDGE_PX / maxEdge;
      return {
        width: Math.max(1, Math.round(w * ratio)),
        height: Math.max(1, Math.round(h * ratio))
      };
    }

    function cropDataUrlToRect(fullDataUrl, cssRect) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          try {
            const scaleX = img.naturalWidth / Math.max(1, window.innerWidth);
            const scaleY = img.naturalHeight / Math.max(1, window.innerHeight);
            const sx = Math.max(0, Math.round(cssRect.left * scaleX));
            const sy = Math.max(0, Math.round(cssRect.top * scaleY));
            const sw = Math.min(img.naturalWidth - sx, Math.max(1, Math.round(cssRect.width * scaleX)));
            const sh = Math.min(img.naturalHeight - sy, Math.max(1, Math.round(cssRect.height * scaleY)));
            const outDims = downscaleCanvasDims(sw, sh);

            const canvas = document.createElement("canvas");
            canvas.width = outDims.width;
            canvas.height = outDims.height;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outDims.width, outDims.height);
            resolve(canvas.toDataURL("image/png"));
          } catch (err) {
            reject(err);
          }
        };
        img.onerror = () => reject(new Error(tr("error.decodeCapture")));
        img.src = fullDataUrl;
      });
    }

    // Fallback for sandbox / environments without chrome.tabs.captureVisibleTab:
    // crops overlapping <canvas> or <img> elements directly in RAM.
    function cropDomVisualFallback(cssRect) {
      const candidates = document.querySelectorAll("canvas, img");
      for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i];
        const r = el.getBoundingClientRect();
        if (r.width < 12 || r.height < 12) continue;
        const ix0 = Math.max(cssRect.left, r.left);
        const iy0 = Math.max(cssRect.top, r.top);
        const ix1 = Math.min(cssRect.left + cssRect.width, r.right);
        const iy1 = Math.min(cssRect.top + cssRect.height, r.bottom);
        if (ix1 - ix0 < 12 || iy1 - iy0 < 12) continue;

        try {
          const srcW = el.tagName === "CANVAS" ? el.width : el.naturalWidth;
          const srcH = el.tagName === "CANVAS" ? el.height : el.naturalHeight;
          if (!srcW || !srcH) continue;
          const scaleX = srcW / r.width;
          const scaleY = srcH / r.height;
          const sx = Math.max(0, Math.round((ix0 - r.left) * scaleX));
          const sy = Math.max(0, Math.round((iy0 - r.top) * scaleY));
          const sw = Math.max(1, Math.round((ix1 - ix0) * scaleX));
          const sh = Math.max(1, Math.round((iy1 - iy0) * scaleY));
          const outDims = downscaleCanvasDims(sw, sh);
          const canvas = document.createElement("canvas");
          canvas.width = outDims.width;
          canvas.height = outDims.height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(el, sx, sy, sw, sh, 0, 0, outDims.width, outDims.height);
          return canvas.toDataURL("image/png");
        } catch (_) {}
      }
      return "";
    }

    function cancelRegionSnip() {
      if (snipMask) {
        snipMask.remove();
        snipMask = null;
      }
    }

    function startRegionSnip() {
      if (window !== window.top) return;
      if (snipMask) {
        cancelRegionSnip();
        return;
      }
      hideAll();

      const mask = document.createElement("div");
      mask.id = SNIP_MASK_ID;

      const hint = document.createElement("div");
      hint.className = "bit-snip-hint";
      hint.textContent = tr("snip.hint");

      const box = document.createElement("div");
      box.className = "bit-snip-box";

      mask.appendChild(box);
      mask.appendChild(hint);
      document.documentElement.appendChild(mask);
      snipMask = mask;

      let startX = 0;
      let startY = 0;
      let dragging = false;

      const cleanupListeners = () => {
        window.removeEventListener("keydown", onEsc, true);
      };

      const onEsc = (ev) => {
        if (fromReader(ev) && ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          cleanupListeners();
          cancelRegionSnip();
        }
      };
      window.addEventListener("keydown", onEsc, true);

      mask.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        if (!fromReader(ev)) return;
        cleanupListeners();
        cancelRegionSnip();
      });

      mask.addEventListener("mousedown", (ev) => {
        if (!fromReader(ev)) return;
        if (ev.button !== 0) {
          cleanupListeners();
          cancelRegionSnip();
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        dragging = true;
        startX = ev.clientX;
        startY = ev.clientY;
        mask.setAttribute("data-dragging", "1");
        box.style.display = "block";
        box.style.left = startX + "px";
        box.style.top = startY + "px";
        box.style.width = "0px";
        box.style.height = "0px";
      });

      mask.addEventListener("mousemove", (ev) => {
        if (!fromReader(ev)) return;
        if (!dragging) return;
        const x0 = Math.min(startX, ev.clientX);
        const y0 = Math.min(startY, ev.clientY);
        const w = Math.abs(ev.clientX - startX);
        const h = Math.abs(ev.clientY - startY);
        box.style.left = x0 + "px";
        box.style.top = y0 + "px";
        box.style.width = w + "px";
        box.style.height = h + "px";
      });

      mask.addEventListener("mouseup", (ev) => {
        if (!fromReader(ev) || !dragging) return;
        dragging = false;
        cleanupListeners();

        const left = Math.min(startX, ev.clientX);
        const top = Math.min(startY, ev.clientY);
        const width = Math.abs(ev.clientX - startX);
        const height = Math.abs(ev.clientY - startY);

        cancelRegionSnip();
        if (width < 14 || height < 14) return;

        const cssRect = { left: left, top: top, width: width, height: height };
        const anchor = {
          left: left,
          top: top,
          bottom: top + height
        };

        // Wait two animation frames so the snip overlay disappears completely from compositor before capture
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            try {
              chrome.runtime.sendMessage({ type: "BILI_CAPTURE_TAB" }, (res) => {
                void (chrome.runtime && chrome.runtime.lastError);
                if (res && res.ok && res.dataUrl) {
                  cropDataUrlToRect(res.dataUrl, cssRect)
                    .then((croppedUrl) => triggerImageTranslate(croppedUrl, anchor))
                    .catch((err) =>
                      showResult({ ok: false, status: 0, body: String((err && err.message) || err) }, anchor)
                    );
                  return;
                }
                const fallbackUrl = cropDomVisualFallback(cssRect);
                if (fallbackUrl) {
                  triggerImageTranslate(fallbackUrl, anchor);
                } else {
                  showResult(
                    { ok: false, status: 0, body: (res && res.body) || tr("error.capture") },
                    anchor
                  );
                }
              });
            } catch (err) {
              const fallbackUrl = cropDomVisualFallback(cssRect);
              if (fallbackUrl) {
                triggerImageTranslate(fallbackUrl, anchor);
              } else {
                showResult({ ok: false, status: 0, body: String((err && err.message) || err) }, anchor);
              }
            }
          });
        });
      });
    }

    return { startRegionSnip, cancelRegionSnip };
  }

  (root.BiliContent = root.BiliContent || {}).snip = { create };
})(typeof globalThis !== "undefined" ? globalThis : this);
