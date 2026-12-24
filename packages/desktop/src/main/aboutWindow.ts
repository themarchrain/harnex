const ABOUT_LOGO_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAAAXNSR0IArs4c6QAAAERlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAA" +
  "GgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAgKADAAQAAAABAAAAgAAAAABIjgR3AAAXrElEQVR4Ae2dZ8xeRXbHL+6FYnoH" +
  "U7JIEWLBoA0gBAQUlgghbaIVWgtBIkS0hBaagsgnmhBddAgJH0CRwxIhsXyCCBHaAkGJbZZQsrCAKQYbG9PBNuCc3/X7f3Le8W0z" +
  "zzyvYbkj3XfamXP+c+ZMvfPctyh612ug10CvgV4DvQZ6DfQa6DXQa6DXQK+BXgO9BnoN9BroNdBroNdAr4FeA70Geg38IWtgk41c" +
  "uSnbbLPNzOnTp09bs2bN1K+//nqaucmGaQNc69atK9M22WSTdcJMmo8rfZR+FQ7kdcSybu3atV9PmTJlzVdffbXW6r3mgw8+WG3F" +
  "144ScxPvDRTdRDxM3rbbbvtHVn5/e35syiK8ozXeHAtvbv4Me6ZaeKqlT7KnynmsMgLSFKaM4vLr+PgydTSkezov3+dJlvwqfj7t" +
  "G4vQ4GutvqsnTZr0mYVXWfj9b7/99lXzF33zzTcLP/7449/7QqMKh5XKKmf77bffzir0c3t+YYznWSPPlgBLU7DVt3L0sAEdcRxp" +
  "CitTdFXpYZrKxPh1/OGhvJCf5DblK2/M/8zK/JcZx79+8cUX93/66acrQ5654iMxgJ122mmWDel/a5X4O3t2BayvIAohjt/FdaXr" +
  "wmtj0kgHTRhEQ53H9PSmjQg3fPjhh/9o5b5qKpuS160FIjjbnH6QAb/ZnoNVmYjitaQoo83VyetSto33sPl12Or4VtD/xmjPXrFi" +
  "xcK6MinpLLiyOWt8hvpf2dC1NxVQJXI2QB0vyepamTo+YXnPt2sZz8OX9+lt4VCWxXezMifMmjVriU0L/9NWvmt+NgOwxv+lgfxn" +
  "e2YhXBUPK9IV2PeRjrqq3iPCP9P4/mzGjBnLvvzyy//OISOLAWy55Zbzrdf/kwGa4kH9kBrf1ztXuEZ/kyz9z80IfmdG8OKwston" +
  "1hYJ1vMPNJJH7dk8JK2pQEjWx1s0UDOqfGT6/VM7R1jcUrwxu27P3VhImaz2DcQd9mzQ+NDUAFfx3h9CA6bzOXZucLuxmDEEm2Ko" +
  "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";

interface CustomAboutDialogHtmlInput {
  applicationName: string;
  appVersion: string;
  copyright: string;
  optimizationLine: string;
  versionLabel: string;
  okButtonLabel: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function createCustomAboutDialogHtml(input: CustomAboutDialogHtmlInput): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
    />
    <title>${escapeHtml(input.applicationName)}</title>
    <style>
      :root {
        color-scheme: light dark;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif;
        --startup-page-bg: #f4f4f5;
        --about-primary: #0a0a0a;
        --about-primary-foreground: #fafafa;
        --about-primary-active: color-mix(in oklab, var(--about-primary) 80%, transparent);
      }

      * {
        box-sizing: border-box;
      }

      html,
      body {
        width: 100%;
        height: 100%;
        margin: 0;
        overflow: hidden;
        background: var(--startup-page-bg);
      }

      body {
        display: grid;
        place-items: center;
        padding: 0;
        user-select: none;
      }

      .about-window {
        width: 100%;
        max-width: 256px;
        height: 280px;
        display: grid;
        place-items: stretch;
        padding: 0;
        background: transparent;
      }

      .about-card {
        width: 100%;
        height: 100%;
        padding: 22px 15px 14px;
        display: flex;
        flex-direction: column;
        border: 0;
        border-radius: 0;
        background: transparent;
        color: #1d1d1f;
        box-shadow: none;
        -webkit-app-region: drag;
      }

      .content {
        width: 100%;
        max-width: 222px;
        margin: 0 auto;
        flex: 1;
        min-height: 0;
      }

      .app-icon {
        width: 52px;
        height: 52px;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 12px;
        background: linear-gradient(180deg, #000000 0%, #151718 100%);
        color: #ffffff;
        box-shadow: 0 10px 13px -3px rgb(0 0 0 / 0.2), 0 4px 5px -3px rgb(0 0 0 / 0.2);
      }

      .app-logo {
        width: 100%;
        height: 100%;
        display: block;
        object-fit: contain;
        border-radius: inherit;
      }

      .title {
        margin: 20px 0 0;
        font-size: 13.5px;
        line-height: 1.18;
        font-weight: 700;
        letter-spacing: 0;
      }

      .meta {
        margin-top: 28px;
        display: flex;
        flex-direction: column;
        gap: 17px;
        font-size: 13px;
        line-height: 1.2;
        font-weight: 400;
        letter-spacing: 0;
        color: #303033;
      }


      .ok-button {
        width: 100%;
        height: 36px;
        border: 0;
        border-radius: 18px;
        background: var(--about-primary);
        color: var(--about-primary-foreground);
        font: inherit;
        font-size: 13px;
        font-weight: 500;
        letter-spacing: 0;
        outline: none;
        cursor: default;
        -webkit-app-region: no-drag;
      }

      .ok-button:active {
        background: var(--about-primary-active);
      }

      @media (prefers-color-scheme: dark) {
        :root {
          --startup-page-bg: #171717;
          --about-primary: #fafafa;
          --about-primary-foreground: #0a0a0a;
          --about-primary-active: color-mix(in oklab, var(--about-primary) 80%, transparent);
        }

        .about-card {
          color: #e8e8e8;
        }

        .meta {
          color: #e2e2e2;
        }
      }
    </style>
  </head>
  <body>
    <main class="about-window" aria-label="${escapeHtml(input.applicationName)} About Window">
      <section class="about-card" role="dialog" aria-modal="true" aria-labelledby="about-title">
        <div class="content">
          <div class="app-icon" aria-hidden="true">
            <img class="app-logo" src="${ABOUT_LOGO_DATA_URL}" alt="" aria-hidden="true" draggable="false" />
          </div>
          <h1 id="about-title" class="title">
            ${escapeHtml(input.applicationName)}<br />
            ${escapeHtml(input.versionLabel)} ${escapeHtml(input.appVersion)}
          </h1>
          <div class="meta">
            ${input.optimizationLine ? `<div>${escapeHtml(input.optimizationLine)}</div>` : ""}
            <div>${escapeHtml(input.copyright)}</div>
          </div>
        </div>
        <div class="spacer"></div>
        <button class="ok-button" type="button" autofocus>${escapeHtml(input.okButtonLabel)}</button>
      </section>
    </main>
    <script>
      const closeWindow = () => window.close();
      document.querySelector(".ok-button")?.addEventListener("click", closeWindow);
      window.addEventListener("keydown", (event) => {
        if (event.key === "Escape" || event.key === "Enter") {
          closeWindow();
        }
      });
    </script>
  </body>
</html>`;
}
