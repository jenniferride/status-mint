
(function () {
  "use strict";

  if (window.StatusMintFooterV1) return;
  window.StatusMintFooterV1 = true;

  const style = document.createElement("style");
  style.textContent = `
    .sm-footer-wrap{
      position:fixed;z-index:50;left:50%;bottom:max(12px,env(safe-area-inset-bottom));
      transform:translateX(-50%);width:calc(100% - 22px);max-width:498px;
      pointer-events:none;
    }
    .sm-footer{
      min-height:76px;padding:8px 12px;display:grid;grid-template-columns:1fr 1fr 1fr;
      align-items:center;gap:5px;background:var(--surface);border:1px solid var(--border);
      border-radius:30px;box-shadow:0 8px 28px rgba(0,0,0,.12);pointer-events:auto;
    }
    .sm-nav-item{
      min-width:0;height:58px;border:0;border-radius:19px;background:transparent;
      color:var(--muted);display:flex;flex-direction:column;align-items:center;
      justify-content:center;gap:3px;font-family:inherit;font-size:11px;font-weight:600;
      transition:background .2s,color .2s,transform .2s;
    }
    .sm-nav-item svg{width:23px;height:23px;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
    .sm-nav-item.active{background:rgba(249,92,75,.09);color:var(--coral)}
    .sm-nav-item:active{transform:scale(.95)}
    .sm-nav-item.status{height:68px;margin-top:-25px;position:relative}
    .sm-nav-item.status .sm-status-circle{
      width:52px;height:52px;border-radius:50%;background:var(--coral);color:#fff;
      display:grid;place-items:center;box-shadow:0 5px 14px rgba(249,92,75,.25);
      border:4px solid var(--surface);
    }
    .sm-nav-item.status svg{width:24px;height:24px}
    .sm-nav-item.status.active .sm-status-circle{transform:translateY(-2px)}
    @media(min-width:600px){.sm-footer-wrap{bottom:24px}}
  `;
  document.head.appendChild(style);

  function mount() {
    if (document.getElementById("statusmintGlobalFooter")) return;

    const wrap = document.createElement("div");
    wrap.className = "sm-footer-wrap";

    wrap.innerHTML = `
      <nav class="sm-footer" id="statusmintGlobalFooter" aria-label="Main navigation">

        <button class="sm-nav-item" type="button" data-target="home" aria-label="Home">
          <svg viewBox="0 0 24 24">
            <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1V10Z"/>
          </svg>
          <span>Home</span>
        </button>

        <button class="sm-nav-item status" type="button" data-target="status" aria-label="Status">
          <span class="sm-status-circle">
            <svg viewBox="0 0 24 24">
              <path d="M12 3v18M3 12h18"/>
            </svg>
          </span>
          <span>Status</span>
        </button>

        <button class="sm-nav-item" type="button" data-target="profile" aria-label="Profile">
          <svg viewBox="0 0 24 24">
            <circle cx="12" cy="8" r="4"/>
            <path d="M4 21c.4-4.5 3.4-7 8-7s7.6 2.5 8 7"/>
          </svg>
          <span>Profile</span>
        </button>

      </nav>
    `;

    document.body.appendChild(wrap);

    wrap.querySelectorAll("[data-target]").forEach(button => {
      button.addEventListener("click", function () {
        window.dispatchEvent(new CustomEvent("statusmint:navigate", {
          detail: { target: button.dataset.target }
        }));
      });
    });
  }

  window.StatusMintFooterSetActive = function (view) {
    const target = view === "homeView" ? "home" :
      view === "statusView" ? "status" :
      view === "profileView" ? "profile" : "";

    document.querySelectorAll(".sm-nav-item").forEach(button => {
      button.classList.toggle("active", button.dataset.target === target);
    });
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
})();
