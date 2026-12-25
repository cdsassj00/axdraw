/**
 * The editor chrome: toolbar, style panel, menus, zoom controls and stats.
 *
 * The UI is rebuilt from `app.state` whenever the app notifies a change, which
 * keeps it in sync without any bespoke diffing.
 */

import type { App } from "../app";
import {
  BACKGROUND_COLORS,
  CANVAS_COLORS,
  EXTENDED_PALETTE,
  FONT_SIZES,
  FONT_STACKS,
  FONT_WEIGHTS,
  ROUGHNESS,
  STROKE_COLORS,
} from "../constants";
import type { Arrowhead, AxElement, FontFamily, ItemStyle, TextElement, ToolType } from "../types";
import { openConfirmDialog, openExportDialog, openHelpDialog, showToast } from "./dialogs";
import { COFFEE_URL, CREDIT_LABEL, CREDIT_URL, extraBoldStroke, isChalkboard } from "../constants";
import { openTemplateDialog } from "./templates";
import { openAiDrawDialog } from "./aiDraw";
import { toggleAiChat } from "./aiChat";
import { LOCALE_NAMES, locale, setLocale, t, type Locale } from "../i18n";
import { button, dismissable, h } from "./dom";
import { iconEl } from "./icons";
import { openRecoverDialog } from "./recover";
import { openBoardForCanvas } from "./classBoard";
import { openEnterCodeDialog } from "./joinCode";
import { createCommandPalette } from "./commandPalette";
import { createRecognitionChip } from "./recognitionChip";
import { forgetRoom, listRecentRooms, roomUrl } from "../scene/recentRooms";
import { cloudChipLabel, cloudErrorText, openCloudDialog, openShareDialog } from "./shareCloud";

interface ToolDefinition {
  tool: ToolType;
  icon: string;
  label: string;
  shortcut: string;
}

const TOOLS: ToolDefinition[] = [
  { tool: "hand", icon: "hand", label: "Hand (pan)", shortcut: "H" },
  { tool: "selection", icon: "selection", label: "Selection", shortcut: "1" },
  { tool: "rectangle", icon: "rectangle", label: "Rectangle", shortcut: "2" },
  { tool: "diamond", icon: "diamond", label: "Diamond", shortcut: "3" },
  { tool: "ellipse", icon: "ellipse", label: "Ellipse", shortcut: "4" },
  { tool: "arrow", icon: "arrow", label: "Arrow", shortcut: "5" },
  { tool: "line", icon: "line", label: "Line", shortcut: "6" },
  { tool: "freedraw", icon: "freedraw", label: "Draw", shortcut: "7" },
  { tool: "text", icon: "text", label: "Text", shortcut: "8" },
  { tool: "image", icon: "image", label: "Image", shortcut: "9" },
  { tool: "eraser", icon: "eraser", label: "Eraser", shortcut: "0" },
  { tool: "frame", icon: "frame", label: "Frame", shortcut: "F" },
  { tool: "laser", icon: "laser", label: "Laser pointer", shortcut: "K" },
];

const SHAPE_TOOLS = new Set<ToolType>(["rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "frame"]);

export function createUI(app: App): void {
  const root = h("div", { class: "ax-ui" });
  app.container.appendChild(root);

  const topLeft = h("div", { class: "top-left" });
  const boardName = boardNameField(app);
  // Where the canvas is kept, always in view: "only in this browser" is the
  // state that loses work, so it doubles as the way to switch the cloud on.
  const cloudChip = h("button", {
    class: "cloud-chip",
    type: "button",
    onclick: () => openCloudDialog(app),
  });
  // A failed cloud save says what went wrong and offers to try again, in
  // view: a hover title alone left people staring at a stuck chip.
  const cloudAlertText = h("span", { class: "cloud-alert-text" });
  const cloudAlert = h("div", { class: "cloud-alert island", role: "alert" }, [
    cloudAlertText,
    h("button", {
      class: "cloud-retry",
      type: "button",
      text: t("Try again"),
      onclick: () => void app.cloud.retry(),
    }),
  ]);
  const toolIsland = h("div", { class: "island", style: { padding: "6px" } });
  const toolbar = h("div", { class: "toolbar island" });
  const topRight = h("div", { class: "top-right" });
  const bottomLeft = h("div", { class: "bottom-left" });
  const bottomRight = h("div", { class: "bottom-right" });
  const panel = h("div", { class: "panel island" });
  // Phones: the style panel is a bottom sheet over half the screen. Opening it
  // on every tap covered the very shape being edited, so there it opens only
  // from its own button, and touching the canvas puts it away again.
  const phone = window.matchMedia("(max-width: 730px)");
  let phonePanelOpen = false;
  const panelToggle = h("button", {
    class: "panel-toggle island",
    type: "button",
    text: t("🎨 Style"),
    onclick: () => {
      phonePanelOpen = !phonePanelOpen;
      render();
    },
  });
  app.container.addEventListener("pointerdown", () => {
    if (!phone.matches || !phonePanelOpen) return;
    phonePanelOpen = false;
    render();
  });
  const welcome = h("div", { class: "welcome" });

  topLeft.append(
    h(
      "div",
      { class: "island", style: { display: "flex", alignItems: "center", gap: "4px", padding: "6px" } },
      [
        button({
          icon: iconEl("menu"),
          title: "Menu",
          onClick: (event) => {
            event.stopPropagation();
            openMainMenu(app, root, topLeft, render);
          },
        }),
        h("span", { class: "brand", text: "axdraw" }),
        boardName,
        cloudChip,
      ],
    ),
    cloudAlert,
    toolIsland,
  );
  // The way to this class's board, large and hard to miss, once the canvas has one.
  const boardGo = h("button", {
    class: "board-go",
    type: "button",
    hidden: true,
    title: t("Class board — post-its, links and files for this canvas"),
    onclick: () => void openBoardForCanvas(app),
    "aria-label": t("Go to this class's board"),
  }, [h("span", { class: "board-go-icon", text: "📋" }), h("span", { text: t("Board") })]) as HTMLButtonElement;
  boardGo.title = t("Go to this class's board");

  // Full view: one switch that puts every menu away, leaving the drawing
  // tools and this corner. It also takes the whole screen where the browser
  // allows; leaving the full screen (Escape) brings the menus back.
  const EXPAND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
  const SHRINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';
  const focusBtn = h("button", { class: "focus-btn", type: "button" }) as HTMLButtonElement;
  const showFullView = (on: boolean): void => {
    root.classList.toggle("is-full-view", on);
    focusBtn.innerHTML = on ? SHRINK : EXPAND;
    focusBtn.title = on ? t("Show the menus again") : t("Full view — hide the menus");
    focusBtn.setAttribute("aria-label", focusBtn.title);
    focusBtn.setAttribute("aria-pressed", String(on));
  };
  showFullView(false);
  focusBtn.addEventListener("click", () => {
    const on = !root.classList.contains("is-full-view");
    showFullView(on);
    if (on) void document.documentElement.requestFullscreen?.().catch(() => undefined);
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  });
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && root.classList.contains("is-full-view")) showFullView(false);
  });
  const cornerActions = h("div", { class: "corner-actions" }, [focusBtn, boardGo]);
  root.append(topLeft, toolbar, topRight, bottomLeft, bottomRight, cornerActions, panel, panelToggle, welcome);

  // Top-centre banner, always shown (no close button): identity + sponsorship.
  root.appendChild(
    h("div", { class: "cdsa-banner" }, [
      h("span", { class: "cdsa-banner-badge", text: "한국형 Excalidraw" }),
      (() => {
        const link = document.createElement("a");
        link.href = "https://cdsa.kr";
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = "CDSA.kr이 만든 무료 화이트보드";
        return link;
      })(),
      (() => {
        const coffee = document.createElement("a");
        coffee.className = "cdsa-banner-coffee";
        coffee.href = COFFEE_URL || "coffee";
        coffee.target = "_blank";
        coffee.rel = "noopener";
        coffee.textContent = "☕ 후원하기";
        return coffee;
      })(),
    ]),
  );

  const credit = h("div", { class: "credit" });
  const creditLink = document.createElement("a");
  creditLink.href = CREDIT_URL;
  creditLink.target = "_blank";
  creditLink.rel = "noopener";
  creditLink.textContent = CREDIT_LABEL;
  credit.appendChild(creditLink);
  const aboutLink = document.createElement("a");
  aboutLink.href = "about";
  aboutLink.target = "_blank";
  aboutLink.textContent = "소개";
  credit.appendChild(aboutLink);
  if (COFFEE_URL) {
    const coffee = document.createElement("a");
    coffee.href = COFFEE_URL;
    coffee.target = "_blank";
    coffee.rel = "noopener";
    coffee.textContent = "☕ 커피 한 잔";
    credit.appendChild(coffee);
  }
  bottomRight.appendChild(credit);

  createRecognitionChip(app, root);
  app.onToggleCommandPalette = createCommandPalette(app, root);

  let sliderActive = false;
  window.addEventListener("pointerup", () => {
    if (sliderActive) {
      sliderActive = false;
      render();
    }
  });

  app.onError = (message) => showToast(root, message);
  app.onMessage = (message) => showToast(root, message);
  app.onContextMenu = (_, clientX, clientY) => openContextMenu(app, root, clientX, clientY, render);

  /* ---------------------------------------------------------------- *
   * Toolbar
   * ---------------------------------------------------------------- */

  function renderToolbar(): void {
    toolbar.replaceChildren();
    toolbar.append(
      button({
        icon: iconEl(app.state.toolLocked ? "lock" : "unlock"),
        title: `Keep selected tool active after drawing — Q`,
        active: app.state.toolLocked,
        onClick: () => {
          app.state.toolLocked = !app.state.toolLocked;
          render();
        },
      }),
      h("div", { class: "separator" }),
    );

    for (const definition of TOOLS) {
      toolbar.append(
        button({
          icon: iconEl(definition.icon),
          title: `${definition.label} — ${definition.shortcut}`,
          shortcut: definition.shortcut,
          active: app.state.tool === definition.tool,
          onClick: () => {
            app.setTool(definition.tool);
          },
        }),
      );
    }
  }

  /* ---------------------------------------------------------------- *
   * Corner islands
   * ---------------------------------------------------------------- */

  function renderCorners(): void {
    // Only the second island is rebuilt. The first holds the canvas-name input,
    // and replaceChildren would take it out of the document — which blurs it
    // mid-edit, fires a commit from inside a render, and loses the caret.
    // Keeping it out of the churn is far simpler than restoring all of that.
    toolIsland.replaceChildren(
      button({
        icon: iconEl("template"),
        label: "Templates",
        className: "btn--wide",
        title: "Templates",
        onClick: () => openTemplateDialog(app),
      }),
      button({
        icon: iconEl("wand"),
        label: "AI",
        className: "btn--wide",
        title: t("Draw with AI"),
        onClick: () => openAiDrawDialog(app),
      }),
      button({
        icon: iconEl("help"),
        label: "챗",
        className: "btn--wide",
        title: t("AI chat"),
        onClick: () => toggleAiChat(app),
      }),
    );

    // The board can change under us: a new canvas, a switch, a shared scene
    // loading. Refresh the field unless the user is in the middle of typing.
    syncBoardName();
    const cloud = cloudChipLabel(app);
    // Icon and words apart, so a phone can keep the icon when the words
    // do not fit — the button must never vanish: on a phone, losing the
    // drawing to a cleared browser is the likeliest of all.
    cloudChip.replaceChildren(
      h("span", { class: "cloud-chip-icon", text: "☁" }),
      h("span", { class: "cloud-chip-label", text: cloud.text.replace(/^☁\s*/, "") }),
    );
    cloudChip.setAttribute("aria-label", cloud.text);
    cloudChip.title = cloud.title;
    cloudChip.dataset.state = cloud.state;
    cloudAlert.hidden = cloud.state !== "error";
    if (cloud.state === "error") {
      const wait = app.cloud.retryingIn;
      cloudAlertText.textContent =
        `${t("Not saved to the cloud")}: ${cloudErrorText(app.cloud.lastError)}` +
        (wait ? ` · ${t("trying again in {n}s").replace("{n}", String(wait))}` : "");
    }

    topRight.replaceChildren(
      ...(COFFEE_URL
        ? [
            h("a", {
              class: "coffee-btn",
              href: COFFEE_URL,
              target: "_blank",
              rel: "noopener",
              title: "☕ 커피 한 잔 후원",
              text: "☕",
            }),
          ]
        : []),
      h("button", {
        class: `board-btn${app.classBoardSlug() ? " is-paired" : ""}`,
        type: "button",
        title: t("Class board — post-its, links and files for this canvas"),
        "aria-label": t("Class board"),
        // The bar is rebuilt on every change; starting the shine from the
        // clock keeps it sweeping smoothly instead of restarting each time.
        style: { "--glint-delay": `-${Math.round(performance.now() % 3200)}ms` },
        onclick: () => void openBoardForCanvas(app),
      }, [h("span", { text: "📋" }), h("span", { class: "board-label", text: ` ${t("Board")}` })]),
      h(
        "button",
        {
          class: `primary-btn share-btn${app.collab ? " is-live" : ""}`,
          type: "button",
          title: app.collab ? t("This canvas is shared live — click for the link") : t("Share this canvas"),
          onclick: () => openShareDialog(app),
        },
        app.collab
          ? [
              h("span", { class: "share-long", text: t("● Live collaboration") }),
              h("span", { class: "share-short", text: t("● Live") }),
            ]
          : [t("Share")],
      ),
      h("div", { class: "island", style: { display: "flex", gap: "2px", padding: "6px" } }, [
        button({
          icon: iconEl("wand"),
          title: `Shape assist — turn rough sketches into clean shapes (${app.state.shapeRecognition ? "on" : "off"})`,
          active: app.state.shapeRecognition,
          onClick: () => {
            app.state.shapeRecognition = !app.state.shapeRecognition;
            showToast(root, app.state.shapeRecognition ? "Shape assist on" : "Shape assist off");
            render();
          },
        }),
        button({
          icon: iconEl("grid"),
          title: "Show grid — Ctrl+'",
          active: app.state.gridEnabled,
          onClick: () => app.toggleGrid(),
        }),
        button({
          icon: iconEl("chalkboard"),
          title: "Chalkboard — black board, deep-green board, off",
          active: isChalkboard(app.state.theme),
          className: "chalk-btn",
          onClick: () => {
            const now = app.cycleChalkboard();
            showToast(root, t(now === "blackboard" ? "Blackboard" : now === "greenboard" ? "Deep-green board" : "Chalkboard off"));
          },
        }),
        button({
          icon: iconEl(app.state.theme === "dark" ? "sun" : "moon"),
          title: "Toggle theme",
          onClick: () => app.setTheme(app.state.theme === "dark" ? "light" : "dark"),
        }),
        button({ icon: iconEl("help"), title: "Keyboard shortcuts — ?", onClick: () => openHelpDialog() }),
      ]),
    );

    const zoomIsland = h("div", { class: "island zoom-island" }, [
      button({ icon: iconEl("minus"), title: "Zoom out — Ctrl+-", onClick: () => app.setZoom(app.state.zoom / 1.1) }),
      h("button", {
        class: "zoom-value",
        type: "button",
        title: "Reset zoom — Ctrl+0",
        text: `${Math.round(app.state.zoom * 100)}%`,
        onclick: () => app.setZoom(1),
      }),
      button({ icon: iconEl("plus"), title: "Zoom in — Ctrl++", onClick: () => app.setZoom(app.state.zoom * 1.1) }),
      button({ icon: iconEl("zoomReset"), title: "Zoom to fit — Shift+1", onClick: () => app.zoomToFit() }),
      button({
        icon: iconEl("locate"),
        title: t("Find drawings"),
        onClick: (event) => {
          event.stopPropagation();
          // Anchor on the button, not the island: the island's left edge sits
          // under the tool rail, and the popover would cover it.
          openClusterList(app, root, event.currentTarget as HTMLElement);
        },
      }),
    ]);

    const historyIsland = h("div", { class: "island", style: { display: "flex", gap: "2px", padding: "4px" } }, [
      button({ icon: iconEl("undo"), title: "Undo — Ctrl+Z", disabled: !app.canUndo, onClick: () => app.undo() }),
      button({ icon: iconEl("redo"), title: "Redo — Ctrl+Shift+Z", disabled: !app.canRedo, onClick: () => app.redo() }),
    ]);

    bottomLeft.replaceChildren(zoomIsland, historyIsland);
    boardGo.hidden = !app.classBoardSlug();
    bottomRight.classList.toggle("is-raised", !boardGo.hidden);
    bottomRight.replaceChildren();
    if (app.state.statsEnabled) bottomRight.append(renderStats(app));
  }

  /* ---------------------------------------------------------------- *
   * Style panel
   * ---------------------------------------------------------------- */

  function renderPanel(): void {
    const selected = app.getSelectedElements();
    const tool = app.state.tool;
    const visible = selected.length > 0 || SHAPE_TOOLS.has(tool) || tool === "text";

    const wanted = visible && !app.state.zenMode && !app.state.viewMode;
    if (!wanted) phonePanelOpen = false;
    panelToggle.hidden = !wanted || !phone.matches || phonePanelOpen;
    panel.hidden = !wanted || (phone.matches && !phonePanelOpen);
    if (panel.hidden) return;

    const types = new Set<string>(selected.length ? selected.map((element) => element.type) : [tool]);
    const style = app.state.currentStyle;
    const has = (...candidates: string[]) => candidates.some((type) => types.has(type));

    const geometry = has("rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "frame");
    const fillable = has("rectangle", "diamond", "ellipse", "line", "arrow", "freedraw");
    const textual = has("text") || tool === "text";
    const linear = has("arrow");
    // The font buttons show the selected text's own font, not the last one picked.
    const pickedText = selected.find((element) => element.type === "text") as TextElement | undefined;
    const shownFamily = pickedText?.fontFamily ?? style.fontFamily;
    const shownWeight = pickedText ? pickedText.fontWeight ?? 400 : style.fontWeight ?? 400;

    panel.replaceChildren();
    if (phone.matches) {
      panel.append(
        h("div", { class: "panel-close-row" }, [
          h("button", {
            class: "panel-close",
            type: "button",
            text: t("✕ Close"),
            onclick: () => {
              phonePanelOpen = false;
              render();
            },
          }),
        ]),
      );
    }

    panel.append(
      section("Stroke", [
        swatchRow(STROKE_COLORS, style.strokeColor, (color) => app.setStyle({ strokeColor: color }), false),
      ]),
    );

    if (fillable) {
      panel.append(
        section("Background", [
          swatchRow(BACKGROUND_COLORS, style.backgroundColor, (color) => app.setStyle({ backgroundColor: color }), true),
        ]),
      );
      if (style.backgroundColor !== "transparent") {
        panel.append(
          section("Fill", [
            optionRow(
              [
                { value: "hachure", label: "▤", title: "Hachure" },
                { value: "cross-hatch", label: "▩", title: "Cross-hatch" },
                { value: "solid", label: "■", title: "Solid" },
                { value: "zigzag", label: "◪", title: "Zigzag" },
              ],
              style.fillStyle,
              (value) => app.setStyle({ fillStyle: value as ItemStyle["fillStyle"] }),
            ),
          ]),
        );
      }
    }

    if (geometry) {
      panel.append(
        section("Stroke width", [
          h("div", { class: "slider-row" }, [
            h("input", {
              type: "range",
              min: "1",
              max: "20",
              step: "1",
              value: String(style.strokeWidth),
              onpointerdown: () => {
                sliderActive = true;
              },
              oninput: (event: Event) => {
                sliderActive = true;
                app.setStyle({ strokeWidth: Number((event.target as HTMLInputElement).value) });
              },
            }),
            h("span", { text: `${style.strokeWidth}px`, style: { fontSize: "12px", minWidth: "34px" } }),
          ]),
        ]),
        section("Stroke style", [
          optionRow(
            [
              { value: "solid", label: "──", title: "Solid" },
              { value: "dashed", label: "╌╌", title: "Dashed" },
              { value: "dotted", label: "···", title: "Dotted" },
            ],
            style.strokeStyle,
            (value) => app.setStyle({ strokeStyle: value as ItemStyle["strokeStyle"] }),
          ),
        ]),
        section("Sloppiness", [
          optionRow(
            [
              { value: String(ROUGHNESS.architect), label: "⌐", title: "Architect" },
              { value: String(ROUGHNESS.artist), label: "≈", title: "Artist" },
              { value: String(ROUGHNESS.cartoonist), label: "∿", title: "Cartoonist" },
            ],
            String(style.roughness),
            (value) => app.setStyle({ roughness: Number(value) }),
          ),
        ]),
      );

      if (has("rectangle", "diamond", "line", "arrow", "frame")) {
        panel.append(
          section("Edges", [
            optionRow(
              [
                { value: "sharp", label: "◺", title: "Sharp" },
                { value: "round", label: "◜", title: "Round" },
              ],
              style.roundness?.type ?? "sharp",
              (value) => app.setStyle({ roundness: { type: value as "sharp" | "round" } }),
            ),
          ]),
        );
      }
    }

    if (linear) {
      panel.append(
        section("Arrowheads", [
          h("div", { class: "option-row" }, [
            arrowheadSelect(style.startArrowhead, (value) => app.setStyle({ startArrowhead: value }), "Start"),
            arrowheadSelect(style.endArrowhead, (value) => app.setStyle({ endArrowhead: value }), "End"),
          ]),
        ]),
      );
    }

    if (textual) {
      panel.append(
        section("Font family", [
          h(
            "div",
            { class: "font-options" },
            (
              [
                ["hand", "Hand-drawn"],
                ["normal", "System"],
                ["code", "Code"],
                ["pretendard", "Pretendard"],
                ["noto", "Noto Sans KR"],
                ["serif", "Noto Serif KR"],
              ] as [FontFamily, string][]
            ).map(([value, name]) =>
              h("button", {
                class: `font-option${shownFamily === value ? " is-active" : ""}`,
                type: "button",
                style: { fontFamily: FONT_STACKS[value] },
                text: t(name),
                onclick: () => app.setStyle({ fontFamily: value }),
              }),
            ),
          ),
        ]),
        section("Font weight", [
          h(
            "div",
            { class: "weight-options" },
            FONT_WEIGHTS.map(({ value, name }) =>
              h("button", {
                class: `weight-option${shownWeight === value ? " is-active" : ""}`,
                type: "button",
                title: t(name),
                "data-weight": String(value),
                style: {
                  fontFamily: FONT_STACKS[shownFamily],
                  fontWeight: String(value),
                  webkitTextStroke: `${extraBoldStroke(shownFamily, value)}em currentColor`,
                },
                text: t(name),
                onclick: () => app.setStyle({ fontWeight: value }),
              }),
            ),
          ),
        ]),
        section("Line height", [
          h("div", { class: "slider-row" }, [
            h("input", {
              type: "range", min: "0.7", max: "1.8", step: "0.05",
              value: String(style.lineHeight ?? 1.25),
              onpointerdown: () => { sliderActive = true; },
              oninput: (event: Event) => {
                sliderActive = true;
                app.setStyle({ lineHeight: Number((event.target as HTMLInputElement).value) });
              },
            }),
            h("span", { text: `${(style.lineHeight ?? 1.25).toFixed(2)}`, style: { fontSize: "12px", minWidth: "34px" } }),
          ]),
        ]),
        section("Letter spacing", [
          h("div", { class: "slider-row" }, [
            h("input", {
              type: "range", min: "-5", max: "5", step: "0.25",
              value: String(style.letterSpacing ?? 0),
              onpointerdown: () => { sliderActive = true; },
              oninput: (event: Event) => {
                sliderActive = true;
                app.setStyle({ letterSpacing: Number((event.target as HTMLInputElement).value) });
              },
            }),
            h("span", { text: `${style.letterSpacing ?? 0}px`, style: { fontSize: "12px", minWidth: "34px" } }),
          ]),
        ]),
        section("Font size", [
          optionRow(
            Object.entries(FONT_SIZES).map(([label, value]) => ({
              value: String(value),
              label,
              title: `${label} (${value}px)`,
            })),
            String(style.fontSize),
            (value) => app.setStyle({ fontSize: Number(value) }),
          ),
        ]),
        section("Text align", [
          optionRow(
            [
              { value: "left", label: "⬅", title: "Left" },
              { value: "center", label: "↔", title: "Center" },
              { value: "right", label: "➡", title: "Right" },
            ],
            style.textAlign,
            (value) => app.setStyle({ textAlign: value as ItemStyle["textAlign"] }),
          ),
        ]),
      );
    }

    panel.append(
      section("Opacity", [
        h("div", { class: "slider-row" }, [
          h("input", {
            type: "range",
            min: "0",
            max: "100",
            step: "10",
            value: String(style.opacity),
            onpointerdown: () => {
              sliderActive = true;
            },
            oninput: (event: Event) => {
              sliderActive = true;
              app.setStyle({ opacity: Number((event.target as HTMLInputElement).value) });
            },
          }),
          h("span", { text: `${style.opacity}%`, style: { fontSize: "12px", minWidth: "34px" } }),
        ]),
      ]),
    );

    if (selected.length) {
      panel.append(
        section("Layers", [
          h("div", { class: "option-row" }, [
            iconOption("sendToBack", "Send to back — Ctrl+Shift+[", () => app.changeZ("back")),
            iconOption("sendBackward", "Send backward — Ctrl+[", () => app.changeZ("backward")),
            iconOption("bringForward", "Bring forward — Ctrl+]", () => app.changeZ("forward")),
            iconOption("bringToFront", "Bring to front — Ctrl+Shift+]", () => app.changeZ("front")),
          ]),
        ]),
      );

      if (selected.length > 1) {
        panel.append(
          section("Align", [
            h("div", { class: "option-row" }, [
              iconOption("alignLeft", "Align left", () => app.align("left")),
              iconOption("alignCenterH", "Centre horizontally", () => app.align("center")),
              iconOption("alignRight", "Align right", () => app.align("right")),
              iconOption("alignTop", "Align top", () => app.align("top")),
              iconOption("alignCenterV", "Centre vertically", () => app.align("middle")),
              iconOption("alignBottom", "Align bottom", () => app.align("bottom")),
              iconOption("distributeH", "Distribute horizontally", () => app.distribute("horizontal")),
              iconOption("distributeV", "Distribute vertically", () => app.distribute("vertical")),
            ]),
          ]),
        );
      }

      panel.append(
        section("Actions", [
          h("div", { class: "option-row" }, [
            iconOption("flipH", "Flip horizontal — Ctrl+Shift+H", () => app.flip("horizontal")),
            iconOption("flipV", "Flip vertical — Ctrl+Shift+V", () => app.flip("vertical")),
            iconOption("duplicate", "Duplicate — Ctrl+D", () => app.duplicate()),
            iconOption(
              selected.some((element) => element.locked) ? "unlock" : "lock",
              "Lock / unlock",
              () => app.toggleLock(),
            ),
            selected.length > 1 ? iconOption("group", "Group — Ctrl+G", () => app.group()) : null,
            selected.some((element) => element.groupIds.length)
              ? iconOption("ungroup", "Ungroup — Ctrl+Shift+G", () => app.ungroup())
              : null,
            iconOption("trash", "Delete — Del", () => app.deleteSelection()),
          ]),
        ]),
      );
    }
  }

  /* ---------------------------------------------------------------- *
   * Welcome hint
   * ---------------------------------------------------------------- */

  function renderWelcome(): void {
    const empty = app.elements.filter((element) => !element.isDeleted).length === 0;
    welcome.hidden = !empty;
    if (empty) {
      welcome.replaceChildren(
        h("strong", { text: "axdraw" }),
        h("div", { text: "Pick a tool and start drawing." }),
        h("div", { text: "Sketch a rough box or circle with the Draw tool — it snaps into a clean shape." }),
        h("div", { text: "Press ? or open the menu for all shortcuts." }),
      );
    }
  }

  // Rebuilding the chrome removes whatever had focus, and removal fires blur
  // synchronously. A blur handler that changes app state would re-enter render
  // while replaceChildren is still walking the old children, which throws
  // ("the node to be removed is no longer a child of this node") and leaves the
  // chrome half-built. Coalesce instead: a render asked for during a render
  // runs once, after.
  let rendering = false;
  let renderQueued = false;
  function render(): void {
    if (rendering) {
      renderQueued = true;
      return;
    }
    rendering = true;
    try {
      if (sliderActive) {
        renderCorners();
      } else {
        renderToolbar();
        renderCorners();
        renderPanel();
        renderWelcome();
      }
    } finally {
      rendering = false;
    }
    if (renderQueued) {
      renderQueued = false;
      render();
    }
  }

  window.addEventListener("keydown", (event) => {
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
    if (event.key === "?" || (event.key === "/" && event.shiftKey)) {
      event.preventDefault();
      openHelpDialog();
    }
  });

  app.subscribe(render);
  render();
}

/* ------------------------------------------------------------------ *
 * Panel building blocks
 * ------------------------------------------------------------------ */

function section(rawLabel: string, children: HTMLElement[]): HTMLElement {
  const label = t(rawLabel);
  return h("div", { class: "panel-section" }, [h("div", { class: "panel-label", text: label }), ...children]);
}

function swatchRow(
  colors: string[],
  current: string,
  onPick: (color: string) => void,
  allowTransparent: boolean,
): HTMLElement {
  const row = h(
    "div",
    { class: "swatch-row" },
    colors.map((color) =>
      h("button", {
        class: `swatch${color === "transparent" ? " swatch--transparent" : ""}${color === current ? " is-active" : ""}`,
        type: "button",
        title: color,
        style: color === "transparent" ? {} : { background: color },
        onclick: () => onPick(color),
      }),
    ),
  );

  const currentSwatch = h("button", {
    class: `swatch swatch--current${current === "transparent" ? " swatch--transparent" : ""}`,
    type: "button",
    title: "More colours",
    style: current === "transparent" ? {} : { background: current },
    onclick: (event: MouseEvent) => {
      event.stopPropagation();
      openColorPicker(event.currentTarget as HTMLElement, current, onPick, allowTransparent);
    },
  });

  return h("div", { class: "swatches" }, [row, currentSwatch]);
}

function optionRow(
  options: { value: string; label: string; title: string }[],
  current: string,
  onPick: (value: string) => void,
): HTMLElement {
  return h(
    "div",
    { class: "option-row" },
    options.map((option) =>
      h("button", {
        class: `option${option.value === current ? " is-active" : ""}`,
        type: "button",
        title: option.title,
        text: option.label,
        onclick: () => onPick(option.value),
      }),
    ),
  );
}

function iconOption(icon: string, title: string, onClick: () => void): HTMLElement {
  const element = h("button", { class: "option", type: "button", title, onclick: onClick });
  element.innerHTML = iconEl(icon);
  return element;
}

const ARROWHEADS: { value: Arrowhead; label: string }[] = [
  { value: "none", label: "—" },
  { value: "arrow", label: "→" },
  { value: "triangle", label: "▶" },
  { value: "triangle-outline", label: "▷" },
  { value: "diamond", label: "◆" },
  { value: "dot", label: "●" },
  { value: "bar", label: "|" },
];

function arrowheadSelect(
  current: Arrowhead,
  onPick: (value: Arrowhead) => void,
  label: string,
): HTMLElement {
  const select = h(
    "select",
    {
      class: "option",
      style: { width: "88px" },
      title: `${label} arrowhead`,
      onchange: (event: Event) => onPick((event.target as HTMLSelectElement).value as Arrowhead),
    },
    ARROWHEADS.map((option) =>
      h("option", { value: option.value, text: `${label[0]} ${option.label}`, selected: option.value === current }),
    ),
  );
  return select;
}

function openColorPicker(
  anchor: HTMLElement,
  current: string,
  onPick: (color: string) => void,
  allowTransparent: boolean,
): void {
  const rect = anchor.getBoundingClientRect();
  const picker = h("div", { class: "dropdown island" });
  picker.style.left = `${Math.min(rect.right + 8, window.innerWidth - 260)}px`;
  picker.style.top = `${Math.min(rect.top, window.innerHeight - 340)}px`;
  picker.style.width = "244px";

  const close = () => {
    dispose();
    picker.remove();
  };

  if (allowTransparent) {
    picker.append(
      h("button", {
        class: "dropdown-item",
        type: "button",
        text: "Transparent",
        onclick: () => {
          onPick("transparent");
          close();
        },
      }),
    );
  }

  for (const [name, shades] of Object.entries(EXTENDED_PALETTE)) {
    picker.append(
      h("div", { class: "swatch-row", style: { marginBottom: "4px" }, title: name },
        shades.map((color) =>
          h("button", {
            class: `swatch${color === current ? " is-active" : ""}`,
            type: "button",
            title: color,
            style: { background: color, width: "20px", height: "20px" },
            onclick: () => {
              onPick(color);
              close();
            },
          }),
        ),
      ),
    );
  }

  picker.append(
    h("div", { class: "dropdown-separator" }),
    h("div", { class: "field-row" }, [
      h("input", {
        type: "color",
        value: current === "transparent" ? "#ffffff" : current,
        oninput: (event: Event) => onPick((event.target as HTMLInputElement).value),
        style: { width: "40px", height: "30px", padding: "0", border: "none", background: "none" },
      }),
      h("input", {
        type: "text",
        value: current,
        placeholder: "#1e1e1e",
        style: { flex: "1", padding: "6px", borderRadius: "6px", border: "1px solid var(--separator)", background: "transparent", color: "var(--text)" },
        onchange: (event: Event) => {
          const value = (event.target as HTMLInputElement).value.trim();
          if (/^#?[0-9a-fA-F]{3,8}$/.test(value)) {
            onPick(value.startsWith("#") ? value : `#${value}`);
            close();
          }
        },
      }),
    ]),
  );

  document.body.appendChild(picker);
  const dispose = dismissable(picker, close);
}

/* ------------------------------------------------------------------ *
 * Menus
 * ------------------------------------------------------------------ */

function menuItem(
  icon: string,
  label: string,
  shortcut: string | null,
  onClick: () => void,
  danger = false,
): HTMLElement {
  const element = h("button", {
    class: `dropdown-item${danger ? " danger" : ""}`,
    type: "button",
    onclick: onClick,
  });
  if (icon) {
    const span = document.createElement("span");
    span.innerHTML = iconEl(icon);
    element.append(span.firstElementChild ?? span);
  }
  element.append(document.createTextNode(t(label)));
  if (shortcut) element.append(h("span", { class: "kbd", text: shortcut }));
  return element;
}

function openMainMenu(app: App, root: HTMLElement, anchor: HTMLElement, refresh: () => void): void {
  const existing = root.querySelector<HTMLElement>(".dropdown[data-menu='main']");
  if (existing) {
    existing.remove();
    return;
  }

  const rect = anchor.getBoundingClientRect();
  const menu = h("div", { class: "dropdown island", dataset: { menu: "main" } });
  menu.style.left = `${rect.left}px`;
  menu.style.top = `${rect.bottom + 8}px`;

  const close = () => {
    dispose();
    menu.remove();
  };
  const run = (action: () => void) => () => {
    action();
    close();
    refresh();
  };

  menu.append(
    menuItem("plus", "New canvas", null, run(() => app.newBoard())),
    menuItem("duplicate", "Boards…", null, run(() => openBoardsDialog(app))),
    menuItem("undo", "되살리기 (지운 도형 · 이전 버전)…", null, run(() => openRecoverDialog(app))),
    menuItem("users", "Class board…", null, run(() => void openBoardForCanvas(app))),
    menuItem("users", "Join with a code…", null, run(() => openEnterCodeDialog(app))),
    menuItem("trash", "Remove empty canvases and rooms", null, run(() => {
      void app.cleanupEmpty().then((removed) => app.reportCleanup(removed));
    })),
    h("div", { class: "dropdown-separator" }),
    menuItem("upload", "Open…", "Ctrl+O", run(() => void app.openFile())),
    menuItem("upload", "Attach file…", null, run(() => app.pickAttachment())),
    menuItem("download", "Save to file", "Ctrl+S", run(() => app.saveToFile())),
    menuItem("image", "Export image…", "Ctrl+E", run(() => openExportDialog(app))),
    menuItem("copy", "Copy canvas to clipboard", null, run(() => void app.copyPngToClipboard())),
    menuItem("copy", "Copy canvas as SVG", null, run(() => void app.copySvgToClipboard())),
    menuItem("link", "Share this canvas…", null, run(() => openShareDialog(app))),
    menuItem("users", "Recent rooms…", null, run(() => openRoomsDialog(app))),
    menuItem("upload", "Cloud saving…", null, run(() => openCloudDialog(app))),
    h("div", { class: "dropdown-separator" }),
    menuItem("grid", `Grid: ${app.state.gridEnabled ? "on" : "off"}`, "Ctrl+'", run(() => app.toggleGrid())),
    menuItem("selection", `Object snapping: ${app.state.snapEnabled ? "on" : "off"}`, null, run(() => {
      app.state.snapEnabled = !app.state.snapEnabled;
    })),
    menuItem("wand", `Shape assist: ${app.state.shapeRecognition ? "on" : "off"}`, null, run(() => {
      app.state.shapeRecognition = !app.state.shapeRecognition;
    })),
    menuItem("zoomReset", `Stats: ${app.state.statsEnabled ? "on" : "off"}`, null, run(() => {
      app.state.statsEnabled = !app.state.statsEnabled;
    })),
    menuItem("frame", `View mode: ${app.state.viewMode ? "on" : "off"}`, null, run(() => {
      app.state.viewMode = !app.state.viewMode;
      app.setTool("selection", false);
    })),
    menuItem("chalkboard", "Blackboard", null, run(() => app.setTheme(app.state.theme === "blackboard" ? "light" : "blackboard"))),
    menuItem("chalkboard", "Deep-green board", null, run(() => app.setTheme(app.state.theme === "greenboard" ? "light" : "greenboard"))),
    menuItem(app.state.theme === "dark" ? "sun" : "moon", "Toggle theme", null, run(() =>
      app.setTheme(app.state.theme === "dark" ? "light" : "dark"),
    )),
    h("div", { class: "dropdown-separator" }),
    h("div", { class: "dropdown-title", text: "Canvas background" }),
    h(
      "div",
      { class: "swatch-row", style: { padding: "4px 10px 8px" } },
      CANVAS_COLORS.map((color) =>
        h("button", {
          class: `swatch${color === app.state.viewBackgroundColor ? " is-active" : ""}`,
          type: "button",
          title: color,
          style: { background: color },
          onclick: () => {
            app.setViewBackgroundColor(color);
            refresh();
          },
        }),
      ),
    ),
    h("div", { class: "dropdown-separator" }),
    h("div", { class: "dropdown-title", text: t("Language") }),
    ...(Object.entries(LOCALE_NAMES) as [Locale, string][]).map(([code, name]) =>
      menuItem(code === locale ? "selection" : "", name, null, () => setLocale(code)),
    ),
    h("div", { class: "dropdown-separator" }),
    menuItem("help", "Keyboard shortcuts", "?", run(() => openHelpDialog())),
    menuItem(
      "trash",
      "Reset the canvas",
      null,
      run(() =>
        openConfirmDialog(
          "Clear canvas",
          "This removes every element from the canvas. You can still undo it afterwards.",
          "Clear canvas",
          () => app.clearCanvas(),
        ),
      ),
      true,
    ),
  );

  root.appendChild(menu);
  const dispose = dismissable(menu, close);
}

/**
 * The current canvas name, editable in place.
 *
 * A board's name is the only thing distinguishing it in the picker, and the
 * picker is the only place it could be set — which meant the name of the
 * canvas you are actually looking at was invisible. Editing commits on blur or
 * Enter; Escape puts the old name back, so an abandoned edit costs nothing.
 */
/**
 * The current canvas name, editable in place.
 *
 * A board's name was the only thing distinguishing it in the picker, and the
 * picker was the only place it could be set — so the name of the canvas you
 * were actually looking at appeared nowhere. Enter or blur commits, Escape
 * restores. This element is created once and deliberately left out of the
 * chrome rebuild, so an edit in progress survives whatever else changes.
 */
let syncBoardName: () => void = () => undefined;

/** Asks for the selection's link; an empty answer removes it. */
function promptLink(app: App): void {
  const current = app.getSelectedElements().find((element) => element.link)?.link ?? "";
  const answer = window.prompt(t("Link address (leave empty to remove)"), current);
  if (answer === null) return;
  app.setLinkOnSelection(answer);
}

function boardNameField(app: App): HTMLInputElement {
  const input = h("input", {
    class: "board-name-input",
    type: "text",
    value: app.currentBoardName(),
    title: t("Rename this canvas"),
    "aria-label": t("Canvas name"),
    spellcheck: "false",
  }) as HTMLInputElement;

  // The canvas being renamed is the one open when typing began, not whatever
  // is open when the edit ends. Safari and iPad do not move focus when a menu
  // button is clicked, so "New canvas" could run while this box still held the
  // half-typed name: the name then landed on the new canvas when the box
  // finally lost focus, and the canvas it was typed for kept its old name.
  let editing: string | null = null;
  input.addEventListener("focus", () => {
    editing = app.currentBoardId();
  });

  const commit = () => {
    const target = editing ?? app.currentBoardId();
    editing = null;
    app.renameBoard(target, input.value);
    // renameBoard refuses a blank name; mirror its decision back into the box
    // so a cleared field does not sit there looking like it saved.
    input.value = app.currentBoardName();
  };

  /**
   * Called on every UI refresh. A different canvas opening mid-edit finishes
   * the edit on the canvas it belongs to, then shows the new canvas's name.
   */
  syncBoardName = () => {
    if (document.activeElement !== input) {
      input.value = app.currentBoardName();
      return;
    }
    if (editing && editing !== app.currentBoardId()) {
      commit();
      input.blur();
    }
  };

  input.addEventListener("keydown", (event) => {
    // Tool shortcuts are single keys bound on window, so every keystroke here
    // has to stop before it reaches them — otherwise typing "rope" changes
    // tool four times.
    event.stopPropagation();
    if (event.key === "Enter") {
      commit();
      input.blur();
    } else if (event.key === "Escape") {
      input.value = app.currentBoardName();
      input.blur();
    }
  });
  input.addEventListener("blur", commit);
  return input;
}

/**
 * "Find drawings" — jump between the islands of work on the board.
 *
 * Zoom to fit answers "show me everything", which stops being useful once a
 * board is big: fitting everything fits the empty space between the drawings
 * too, and you get a screen of specks. This answers the question people
 * actually have, which is "where did I put it".
 */
function openClusterList(app: App, root: HTMLElement, anchor: HTMLElement): void {
  const clusters = app.listClusters();
  if (clusters.length <= 1) {
    // One island means zoom-to-fit already does the job; say so rather than
    // opening a list with a single row in it.
    app.zoomToFit();
    return;
  }

  let close = () => {};
  const rows = clusters.slice(0, 30).map((cluster, index) => {
    const width = Math.round(cluster.bounds.x2 - cluster.bounds.x1);
    const height = Math.round(cluster.bounds.y2 - cluster.bounds.y1);
    const types = [...new Set(cluster.elements.map((element) => element.type))].slice(0, 3).join(", ");
    return h(
      "button",
      {
        class: "cluster-row",
        type: "button",
        onclick: () => {
          app.zoomToCluster(index);
          close();
        },
      },
      [
        h("span", { class: "cluster-count", text: `${cluster.elements.length} ${t("elements")}` }),
        h("span", { class: "cluster-meta", text: `${types} · ${width}×${height}` }),
      ],
    );
  });

  const existing = root.querySelector<HTMLElement>(".cluster-popover");
  if (existing) {
    existing.remove();
    return;
  }

  const popover = h("div", { class: "island cluster-popover" }, [
    h("div", { class: "cluster-title", text: `${t("Find drawings")} · ${clusters.length}` }),
    ...rows,
  ]);
  const rect = anchor.getBoundingClientRect();
  // Sits above the zoom island, which lives at the bottom of the window.
  popover.style.left = `${rect.left}px`;
  popover.style.bottom = `${window.innerHeight - rect.top + 8}px`;

  let dispose = () => {};
  close = () => {
    dispose();
    popover.remove();
  };
  root.appendChild(popover);
  dispose = dismissable(popover, close);
}

/** Boards — every canvas saved in this browser, newest first. */
function openBoardsDialog(app: App): void {
  const backdrop = h("div", { class: "modal-backdrop" });
  const close = (): void => backdrop.remove();
  backdrop.addEventListener("pointerdown", (event) => {
    if (event.target === backdrop) close();
  });
  window.addEventListener("keydown", function onKey(event) {
    if (event.key === "Escape") {
      close();
      window.removeEventListener("keydown", onKey);
    }
  });

  const list = h("div", { class: "board-list" });
  const renderRows = (): void => {
    list.replaceChildren(
      ...app.listBoards().map((board) =>
        h("div", { class: "board-row" }, [
          h(
            "button",
            {
              class: `board-open${board.id === app.currentBoardId() ? " is-current" : ""}`,
              type: "button",
              onclick: () => {
                app.openBoard(board.id);
                close();
              },
            },
            [
              h("span", { class: "board-name" }, [
                board.name,
                board.room ? h("span", { class: "board-badge is-live", text: t("Live") }) : null,
                board.shareId ? h("span", { class: "board-badge", text: t("Received copy") }) : null,
                board.remote ? h("span", { class: "board-badge", text: t("In the cloud") }) : null,
              ]),
              h("span", {
                class: "board-date",
                text: `${
                  board.remote
                    ? t("in your account")
                    : t("{n} shapes").replace("{n}", String(app.boardDrawingCount(board.id)))
                } · ${new Date(board.updated).toLocaleString()}`,
              }),
            ],
          ),
          h("button", {
            class: "secondary-btn board-rename",
            type: "button",
            text: t("Rename"),
            title: t("Rename this canvas"),
            onclick: () => {
              const next = window.prompt(t("Canvas name"), board.name);
              if (next === null) return;
              app.renameBoard(board.id, next);
              renderRows();
            },
          }),
          h("button", {
            class: "secondary-btn board-delete",
            type: "button",
            text: t("Delete"),
            onclick: () => {
              // In an account the earlier versions go too, so nothing could bring it back.
              const saved = app.cloud.account && (board.cloudSynced || board.remote);
              if (saved && !window.confirm(t("Delete this canvas from your account, with its earlier versions? This cannot be undone."))) return;
              app.deleteBoard(board.id);
              renderRows();
            },
          }),
        ]),
      ),
    );
  };
  renderRows();

  backdrop.append(
    h("div", { class: "modal island", style: { width: "min(480px, 100%)" } }, [
      h("div", { class: "modal-header" }, [
        h("h2", { text: t("Boards") }),
        h("button", {
          class: "primary-btn",
          type: "button",
          text: t("+ New canvas"),
          onclick: () => {
            app.newBoard();
            close();
          },
        }),
      ]),
      app.cloud.account
        ? null
        : h("button", {
            class: "cloud-banner",
            type: "button",
            text: t("These canvases are only in this browser. Save them to the cloud for free →"),
            onclick: () => {
              close();
              openCloudDialog(app);
            },
          }),
      list,
    ]),
  );
  document.body.appendChild(backdrop);
}

/**
 * Recent rooms — the way back into a collaboration room.
 *
 * The relay stores nothing, so a room whose link is gone is unreachable.
 * This list is local to the browser; it is a convenience, not a backup.
 */
function openRoomsDialog(app: App): void {
  const backdrop = h("div", { class: "modal-backdrop" });
  const close = (): void => backdrop.remove();
  backdrop.addEventListener("pointerdown", (event) => {
    if (event.target === backdrop) close();
  });
  window.addEventListener("keydown", function onKey(event) {
    if (event.key === "Escape") {
      close();
      window.removeEventListener("keydown", onKey);
    }
  });

  const list = h("div", { class: "board-list" });
  const renderRows = (): void => {
    const rooms = listRecentRooms();
    if (!rooms.length) {
      list.replaceChildren(h("p", { class: "rooms-empty", text: t("No rooms visited from this browser yet.") }));
      return;
    }
    list.replaceChildren(
      ...rooms.map((room) =>
        h("div", { class: "board-row" }, [
          h(
            "button",
            {
              class: `board-open${app.collab?.id === room.id ? " is-current" : ""}`,
              type: "button",
              onclick: () => {
                // Rejoining is a fragment change; the app joins on load.
                location.href = roomUrl(room);
                location.reload();
              },
            },
            [
              h("span", { class: "board-name", text: room.name || room.id.slice(0, 8) }),
              h("span", { class: "board-date", text: new Date(room.visited).toLocaleString() }),
            ],
          ),
          h("button", {
            class: "secondary-btn board-rename",
            type: "button",
            text: t("Copy link"),
            onclick: () => {
              void navigator.clipboard.writeText(roomUrl(room));
            },
          }),
          h("button", {
            class: "secondary-btn board-delete",
            type: "button",
            text: t("Delete"),
            title: t("Remove from this list — the room itself is unaffected"),
            onclick: () => {
              forgetRoom(room.id);
              renderRows();
            },
          }),
        ]),
      ),
    );
  };
  renderRows();

  backdrop.append(
    h("div", { class: "modal island", style: { width: "min(520px, 100%)" } }, [
      h("div", { class: "modal-header" }, [h("h2", { text: t("Recent rooms") })]),
      h("p", {
        class: "rooms-note",
        text: t("A room's drawing is saved on the server, encrypted. This list of links lives in this browser only."),
      }),
      list,
    ]),
  );
  document.body.appendChild(backdrop);
}

/**
 * Move the selection onto another canvas — the way to break a canvas that has
 * turned into a pile of unrelated work back into separate ones.
 */
function openMoveToBoardDialog(app: App): void {
  const count = app.getSelectedElements().length;
  if (!count) return;

  const backdrop = h("div", { class: "modal-backdrop" });
  const close = (): void => backdrop.remove();
  backdrop.addEventListener("pointerdown", (event) => {
    if (event.target === backdrop) close();
  });
  window.addEventListener("keydown", function onKey(event) {
    if (event.key === "Escape") {
      close();
      window.removeEventListener("keydown", onKey);
    }
  });

  const current = app.currentBoardId();
  const others = app.listBoards().filter((board) => board.id !== current);

  const list = h("div", { class: "board-list" }, [
    h("button", {
      class: "board-open",
      type: "button",
      onclick: () => {
        app.moveSelectionToBoard(null);
        close();
      },
    }, [h("span", { class: "board-name", text: t("+ A new canvas") })]),
    ...others.map((board) =>
      h("button", {
        class: "board-open",
        type: "button",
        onclick: () => {
          app.moveSelectionToBoard(board.id);
          close();
        },
      }, [
        h("span", { class: "board-name", text: board.name }),
        h("span", { class: "board-date", text: new Date(board.updated).toLocaleString() }),
      ]),
    ),
  ]);

  backdrop.append(
    h("div", { class: "modal island", style: { width: "min(480px, 100%)" } }, [
      h("div", { class: "modal-header" }, [h("h2", { text: t("Move to canvas") })]),
      h("p", { class: "rooms-note", text: `${count}${t(" elements will move. Undo brings them back.")}` }),
      list,
    ]),
  );
  document.body.appendChild(backdrop);
}

function openContextMenu(
  app: App,
  root: HTMLElement,
  clientX: number,
  clientY: number,
  refresh: () => void,
): void {
  root.querySelector(".dropdown[data-menu='context']")?.remove();

  const selected = app.getSelectedElements();
  const menu = h("div", { class: "dropdown island", dataset: { menu: "context" } });
  menu.style.left = `${Math.min(clientX, window.innerWidth - 240)}px`;
  menu.style.top = `${Math.min(clientY, window.innerHeight - 320)}px`;

  const close = () => {
    dispose();
    menu.remove();
  };
  const run = (action: () => void) => () => {
    action();
    close();
    refresh();
  };

  if (!selected.length) {
    menu.append(
      menuItem("copy", "Paste", "Ctrl+V", run(() => app.pasteFromClipboard())),
      menuItem("upload", "Attach file…", null, run(() => app.pickAttachment())),
      menuItem("selection", "Select all", "Ctrl+A", run(() => app.selectAll())),
      menuItem("grid", `${app.state.gridEnabled ? "Hide" : "Show"} grid`, "Ctrl+'", run(() => app.toggleGrid())),
      menuItem("zoomReset", "Zoom to fit", "Shift+1", run(() => app.zoomToFit())),
      menuItem("unlock", "Unlock all elements", null, run(() => app.unlockAll())),
    );
  } else {
    menu.append(
      menuItem("copy", "Copy", "Ctrl+C", run(() => app.copySelection())),
      menuItem("duplicate", "Duplicate", "Ctrl+D", run(() => app.duplicate())),
      menuItem("copy", "Copy as PNG", null, run(() => void app.copyPngToClipboard())),
      menuItem("copy", "Copy as SVG", null, run(() => void app.copySvgToClipboard())),
      menuItem("template", "Move to canvas…", null, run(() => openMoveToBoardDialog(app))),
      menuItem("link", "Link…", null, run(() => promptLink(app))),
      h("div", { class: "dropdown-separator" }),
      menuItem("bringToFront", "Bring to front", "Ctrl+Shift+]", run(() => app.changeZ("front"))),
      menuItem("bringForward", "Bring forward", "Ctrl+]", run(() => app.changeZ("forward"))),
      menuItem("sendBackward", "Send backward", "Ctrl+[", run(() => app.changeZ("backward"))),
      menuItem("sendToBack", "Send to back", "Ctrl+Shift+[", run(() => app.changeZ("back"))),
      h("div", { class: "dropdown-separator" }),
    );
    if (selected.some((element: AxElement) => element.type === "freedraw")) {
      menu.append(
        menuItem("wand", "Convert to shape", null, run(() => app.convertSelectedFreedraw())),
        h("div", { class: "dropdown-separator" }),
      );
    }
    if (selected.some((element: AxElement) => app.attachmentFor(element))) {
      menu.append(
        menuItem("download", "Download file", null, run(() => app.downloadSelectedAttachment())),
        h("div", { class: "dropdown-separator" }),
      );
    }
    if (selected.length > 1) {
      menu.append(menuItem("group", "Group selection", "Ctrl+G", run(() => app.group())));
    }
    if (selected.some((element: AxElement) => element.groupIds.length)) {
      menu.append(menuItem("ungroup", "Ungroup selection", "Ctrl+Shift+G", run(() => app.ungroup())));
    }
    menu.append(
      menuItem("flipH", "Flip horizontal", "Ctrl+Shift+H", run(() => app.flip("horizontal"))),
      menuItem("flipV", "Flip vertical", "Ctrl+Shift+V", run(() => app.flip("vertical"))),
      menuItem(
        selected.some((element: AxElement) => element.locked) ? "unlock" : "lock",
        selected.some((element: AxElement) => element.locked) ? "Unlock" : "Lock",
        null,
        run(() => app.toggleLock()),
      ),
      h("div", { class: "dropdown-separator" }),
      menuItem("trash", "Delete", "Del", run(() => app.deleteSelection()), true),
    );
  }

  root.appendChild(menu);
  const dispose = dismissable(menu, close);
}

/* ------------------------------------------------------------------ *
 * Stats
 * ------------------------------------------------------------------ */

function renderStats(app: App): HTMLElement {
  const stats = app.getStats();
  const selected = app.getSelectedElements();
  const container = h("div", { class: "island stats" }, [
    h("div", { class: "stats-title", text: "Canvas" }),
    row("Elements", String(stats.elements)),
    row("Zoom", `${Math.round(stats.zoom * 100)}%`),
    row("Pointer", `${Math.round(stats.pointer.x)}, ${Math.round(stats.pointer.y)}`),
  ]);

  if (selected.length === 1) {
    const element = selected[0];
    container.append(
      h("div", { class: "stats-title", text: "Selected" }),
      numberRow("X", Math.round(element.x), (value) => app.setElementProperty("x", value)),
      numberRow("Y", Math.round(element.y), (value) => app.setElementProperty("y", value)),
      numberRow("W", Math.round(element.width), (value) => app.setElementProperty("width", value)),
      numberRow("H", Math.round(element.height), (value) => app.setElementProperty("height", value)),
      numberRow("A", Math.round((element.angle * 180) / Math.PI), (value) =>
        app.setElementProperty("angle", value),
      ),
    );
  } else if (selected.length > 1) {
    container.append(h("div", { class: "stats-title", text: "Selected" }), row("Count", String(selected.length)));
  }

  return container;
}

function row(label: string, value: string): HTMLElement {
  return h("div", { class: "stats-row" }, [h("span", { text: label }), h("strong", { text: value })]);
}

function numberRow(label: string, value: number, onChange: (value: number) => void): HTMLElement {
  return h("div", { class: "stats-row" }, [
    h("span", { text: label }),
    h("input", {
      type: "number",
      value: String(value),
      onchange: (event: Event) => {
        const parsed = Number((event.target as HTMLInputElement).value);
        if (Number.isFinite(parsed)) onChange(parsed);
      },
    }),
  ]);
}
