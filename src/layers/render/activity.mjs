/**
 * W-43's second reading: what a page did that can change a pixel, whether or not a screenshot saw it (WEB_TOPS.md
 * section 7). A frame that falls between two samples is not seen; the work that would draw it is.
 *
 * Every function handed to the page is serialised, so each holds all it calls.
 */

/** Installed before the page's own scripts on a reduce cell. It only listens and counts: it writes nothing. */
export const ACTIVITY_RECORDER = () => {
  const frame = globalThis.requestAnimationFrame.bind(globalThis);
  const counts = new Map();
  const ids = new WeakMap([[globalThis.document, 0]]);
  const roots = new Set();
  const closedHosts = new WeakSet();
  /** Every shadow root the page attached, closed or open, by its host: the page never sees this map. */
  const kept = new WeakMap();
  const workers = new Set();
  let serial = 0;
  const idOf = (element) => {
    if (!ids.has(element)) ids.set(element, (serial += 1));
    return ids.get(element);
  };
  const note = (element, source, attribute = "") => {
    const key = `${String(idOf(element ?? globalThis.document))}|${source}|${attribute}`;
    const found = counts.get(key) ?? { key, element, source, attribute, count: 0 };
    found.count += 1;
    counts.set(key, found);
  };

  // A canvas outside the document shows nothing; what is copied from it counts where it is copied to.
  const own = new WeakMap();
  const ownNote = (element) => own.set(element, (own.get(element) ?? 0) + 1);
  const drew = (canvas, source) => {
    if (canvas && canvas.isConnected) {
      note(canvas, source);
      ownNote(canvas);
    }
  };
  const counting = (call, canvasOf, source) =>
    function counted(...args) {
      drew(canvasOf(this), source);
      return call.apply(this, args);
    };
  const wrapDraw = (proto, name, source) => {
    const call = Reflect.get(proto, name);
    if (typeof call !== "function") return;
    Object.defineProperty(proto, name, {
      value: counting(call, (context) => context.canvas, source),
      writable: true,
      configurable: true,
    });
  };
  const wrap = (kind, names, source) => {
    if (kind === undefined) return;
    for (const name of names.split(" ")) wrapDraw(kind.prototype, name, source);
  };
  const extended = new WeakSet();
  const drawsOf = (extension) =>
    Object.getOwnPropertyNames(Object.getPrototypeOf(extension)).filter((name) =>
      /^(multiD|d)raw(Arrays|Elements|Range)/u.test(name),
    );
  const wrapExtension = (extension, context) => {
    if (extended.has(extension)) return;
    extended.add(extension);
    for (const name of drawsOf(extension)) {
      const call = Reflect.get(extension, name).bind(extension);
      Object.defineProperty(extension, name, {
        value: counting(call, () => context.canvas, "draws (webgl)"),
        writable: true,
        configurable: true,
      });
    }
  };
  const wrapExtensions = (kind) => {
    if (kind === undefined) return;
    const call = kind.prototype.getExtension;
    kind.prototype.getExtension = function found(name) {
      const extension = call.call(this, name);
      if (extension !== null) wrapExtension(extension, this);
      return extension;
    };
  };
  const installDraws = () => {
    wrap(
      globalThis.CanvasRenderingContext2D,
      "fill stroke fillRect strokeRect clearRect fillText strokeText drawImage putImageData reset drawFocusIfNeeded",
      "draws (2d)",
    );
    for (const kind of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
      wrap(
        kind,
        "drawArrays drawElements drawArraysInstanced drawElementsInstanced drawRangeElements clear clearBufferfv clearBufferiv clearBufferuiv clearBufferfi blitFramebuffer",
        "draws (webgl)",
      );
      wrapExtensions(kind);
    }
    wrap(
      globalThis.ImageBitmapRenderingContext,
      "transferFromImageBitmap",
      "draws (bitmaprenderer)",
    );
    // A webgpu canvas changes only through the texture it hands out, whether or not that is ever presented.
    wrap(globalThis.GPUCanvasContext, "getCurrentTexture", "draws (webgpu)");
  };
  // Taken before `finish` is wrapped to count starts: the rig finishing a transition of its own is no start of the page's.
  const finishQuietly = globalThis.Animation.prototype.finish;
  const installAnimations = () => {
    const proto = globalThis.Animation.prototype;
    const targetOf = (animation) => (animation.effect === null ? null : animation.effect.target);
    const animate = globalThis.Element.prototype.animate;
    globalThis.Element.prototype.animate = function starting(...args) {
      note(this, "animation starts");
      return animate.apply(this, args);
    };
    for (const name of ["play", "reverse", "finish"]) {
      const call = Reflect.get(proto, name);
      Object.defineProperty(proto, name, {
        value: function controlled(...args) {
          note(targetOf(this), "animation starts");
          return call.apply(this, args);
        },
        writable: true,
        configurable: true,
      });
    }
    for (const name of ["startTime", "currentTime"]) {
      const { get, set } = Object.getOwnPropertyDescriptor(proto, name);
      Object.defineProperty(proto, name, {
        get,
        set(value) {
          note(targetOf(this), "animation starts");
          set.call(this, value);
        },
        configurable: true,
        enumerable: true,
      });
    }
  };
  const installWorkers = () => {
    const canvas = globalThis.HTMLCanvasElement.prototype;
    const transfer = canvas.transferControlToOffscreen;
    canvas.transferControlToOffscreen = function transferred() {
      const offscreen = transfer.call(this);
      workers.add(this);
      return offscreen;
    };
  };

  const hostOf = (node) => node.getRootNode().host ?? null;
  const elementOf = (node) => (node.nodeType === 1 ? node : (node.parentElement ?? hostOf(node)));
  const changed = (record) => {
    if (!record.target.isConnected) return;
    const kind = record.type === "attributes" ? "attribute change" : "document change";
    note(elementOf(record.target), kind, record.attributeName ?? "");
  };
  const observer = new globalThis.MutationObserver((records) => records.forEach(changed));
  const scrolled = (event) => note(elementOf(event.target), "scrolls");
  // Work that starts and ends between two samples is seen by neither a screenshot nor a read of what runs now, so each
  // start is counted as it happens. The rig's own sheet starts caret-color transitions, which show nothing.
  const STARTS = {
    animationstart: "animation starts",
    transitionrun: "transition starts",
    beginEvent: "SVG animation begins",
    play: "media plays",
    playing: "media plays",
    loadeddata: "media loads",
    seeked: "media seeks",
    timeupdate: "media plays",
    focusin: "focus moves",
  };
  // A video's own activity: its first frame loading, a seek, its clock moving, playing.
  const OWN_MEDIA = new Set(["loadeddata", "seeked", "timeupdate", "playing", "play"]);
  const where = (target) => (target.nodeType ? elementOf(target) : null);
  const startNote = (event) => (Object.hasOwn(STARTS, event.type) ? STARTS[event.type] : "");
  const started = (event) => {
    if (event.propertyName !== "caret-color") note(where(event.target), startNote(event));
    if (OWN_MEDIA.has(event.type) && event.target.localName === "video") ownNote(event.target);
  };
  const watch = (root) => {
    roots.add(root);
    for (const type of Object.keys(STARTS)) root.addEventListener(type, started, true);
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    root.addEventListener("scroll", scrolled, true);
  };
  const installRoots = () => {
    watch(globalThis.document);
    globalThis.document.addEventListener("selectionchange", () => note(null, "selection change"));
    const attach = globalThis.Element.prototype.attachShadow;
    globalThis.Element.prototype.attachShadow = function attached(init) {
      const root = attach.call(this, init);
      kept.set(this, root);
      if (init.mode === "closed") closedHosts.add(this);
      watch(root);
      return root;
    };
  };
  /** A host's root: the one kept from attachShadow, else the one the page can still see. */
  const rootOf = (element) => kept.get(element) ?? element.shadowRoot;
  const inner = (element) => rootOf(element)?.activeElement;
  const deepest = (element) => (element && inner(element) ? deepest(inner(element)) : element);
  const TEXT = new Set(["text", "search", "email", "url", "tel", "password", "number"]);
  const textInput = (one) => one.localName === "input" && TEXT.has(one.type);
  const takesText = (one) =>
    one.isContentEditable || one.localName === "textarea" || textInput(one);
  /**
   * A colour no caret can be seen in: `transparent`, or any colour whose alpha is 0, however it is written — a computed
   * `rgba(204, 0, 0, 0)`, a keyframe's `rgb(0 0 0 / 0)`, a `color()` with a slash. No alpha stated means opaque.
   */
  const alphaToken = (body) => {
    const slash = body.split("/");
    if (slash.length > 1) return slash.at(-1).trim();
    const parts = body.split(",");
    return parts.length < 4 ? "1" : parts.at(-1).trim();
  };
  const alphaOf = (colour) => {
    const text = String(colour).trim().toLowerCase();
    if (text === "transparent") return 0;
    const body = /\(([^()]*)\)$/u.exec(text);
    const last = body === null ? "1" : alphaToken(body[1]);
    return last.endsWith("%") ? Number.parseFloat(last) / 100 : Number.parseFloat(last);
  };
  const invisible = (colour) => alphaOf(colour) === 0;
  const shows = (one) => takesText(one) && !invisible(globalThis.getComputedStyle(one).caretColor);
  /** Every caret-color transition running, in every root: what the switching of the rig's sheet may start. */
  const caretTransitions = () =>
    [...roots].flatMap((root) =>
      root.getAnimations().filter((one) => one.transitionProperty === "caret-color"),
    );
  /** The colours a transition or animation of the caret passes through, or null when it is not about the caret. */
  const colours = (animation) => {
    try {
      const frames = animation.effect.getKeyframes();
      return frames.some((one) => "caretColor" in one) ? frames.map((one) => one.caretColor) : null;
    } catch {
      return null;
    }
  };
  const parentOf = (node) => node.parentElement ?? node.getRootNode().host ?? null;
  /** The animations, the page's own, that act on the field's caret colour: its, or an ancestor's it inherits. */
  const caretAnimations = (element) => {
    const found = [];
    for (let node = element; node !== null; node = parentOf(node)) {
      found.push(...node.getAnimations().filter((one) => colours(one) !== null));
    }
    return found;
  };
  /**
   * Whether the page itself has a caret-color transition or animation on the field that passes through a colour that
   * can be seen. Every colour counts: from, to and each keyframe, read from the animation; one with fewer than two
   * keyframes has an end the page does not state, and counts. It is read, never finished or cancelled.
   */
  const fades = (element) =>
    caretAnimations(element).some((one) => {
      const seen = colours(one);
      return seen.length < 2 || !seen.every(invisible);
    });
  const textual = (element) => Boolean(element) && takesText(element);
  /**
   * The caret colour read with the rig's sheet off, which is put back, with a flush, before the run ends. Style is
   * flushed with it off so the transition that switching starts exists, and that transition (only a transition that was
   * not running before the switch; the page's own are not touched) is finished so the colour read is the one the
   * page's style ends on and not the transition's start. Every such transition is cancelled before the run ends.
   */
  const readWithoutSheet = (sheet, element) => {
    const before = new Set(caretTransitions());
    const started = () => caretTransitions().filter((one) => !before.has(one));
    sheet.disabled = true;
    try {
      globalThis.getComputedStyle(element).getPropertyValue("caret-color");
      for (const one of started()) finishQuietly.call(one);
      return shows(element);
    } finally {
      for (const one of started()) one.cancel();
      sheet.disabled = false;
      // Style is flushed with the sheet on again, so a transition back to transparent starts and is cancelled now.
      globalThis.getComputedStyle(element).getPropertyValue("caret-color");
      for (const one of started()) one.cancel();
    }
  };
  const readOf = (element) => {
    const sheet = globalThis.__wtCaret?.sheet;
    return sheet === undefined ? shows(element) : readWithoutSheet(sheet, element);
  };
  /** When each field's caret was last read as visible. */
  const caretSeen = new WeakMap();
  /** A transition time in ms, as computed style writes it: `0.4s`, `400ms`, `0s`. */
  const msOf = (text) => {
    const said = text.trim();
    const value = Number.parseFloat(said);
    return said.endsWith("ms") ? value : value * 1000;
  };
  const partsOf = (text) => text.split(",").map((one) => one.trim());
  /** The list's entry at `at`, cycling as CSS does, or a zero. */
  const entryAt = (list, at) => list[at % list.length] ?? "0s";
  /**
   * How long a caret-color transition the element declares, in ms. The rig's sheet hides every caret, so a page that
   * hides a visible caret with a transition starts none under it; the declared duration and delay are the time the
   * page would have gone on showing it.
   */
  const declaredCaretMs = (element) => {
    const style = globalThis.getComputedStyle(element);
    const properties = partsOf(style.transitionProperty);
    const durations = partsOf(style.transitionDuration);
    const delays = partsOf(style.transitionDelay);
    let most = 0;
    properties.forEach((property, at) => {
      if (property !== "caret-color" && property !== "all") return;
      most = Math.max(most, msOf(entryAt(durations, at)) + msOf(entryAt(delays, at)));
    });
    return most;
  };
  /** Whether the caret can be seen now, remembering when it last was. */
  const shownNow = (element) => {
    if (!readOf(element)) return false;
    caretSeen.set(element, globalThis.performance.now());
    return true;
  };
  /** Whether a caret seen at this element is still fading: the transition the page declared has not had its time. */
  const fading = (element) => {
    const seen = caretSeen.get(element);
    return seen !== undefined && globalThis.performance.now() < seen + declaredCaretMs(element);
  };
  /**
   * Whether the focused field blinks a caret as the page itself styles it. A caret-color transition or animation of the
   * page's own that passes through a visible colour counts, all the while it runs. Otherwise the rig's own sheet, which
   * hides the caret except where a running page transition outranks it, is switched off, the computed caret colour
   * is read, and the sheet is switched on again, all in
   * one synchronous run: no frame renders in between, so no pixel moves. Computed style holds what the cascade,
   * `:has`, `:checked` and the rest give, so nothing is inferred from what changed since.
   */
  const caret = () => {
    const element = deepest(globalThis.document.activeElement);
    if (!textual(element)) return { element, blinks: false };
    if (fades(element) || shownNow(element)) return { element, blinks: true };
    return { element, blinks: fading(element) };
  };
  installDraws();
  installAnimations();
  installWorkers();
  installRoots();
  globalThis.__webtopsActivity = {
    frame,
    counts,
    roots,
    closedHosts,
    workers,
    note,
    watch,
    caret,
    ownOf: (element) => own.get(element) ?? 0,
  };
};

/** Style sheets change with no mutation record, so every frame each sheet's text is compared with the last. */
export const WATCH_SHEETS = () => {
  const state = globalThis.__webtopsActivity;
  const ruleText = (rule) =>
    rule.styleSheet ? `${rule.cssText}${sheetText(rule.styleSheet)}` : rule.cssText;
  const sheetText = (sheet) => {
    try {
      return [...sheet.cssRules].map(ruleText).join("\n");
    } catch {
      return "unreadable";
    }
  };
  // The rig's own sheet hides the caret from its screenshots, and is no change of the page's.
  const isTheRigs = (sheet) =>
    globalThis.__wtCaret !== undefined && sheet === globalThis.__wtCaret.sheet;
  const sheetsOf = (root) =>
    [...root.styleSheets, ...root.adoptedStyleSheets].filter((sheet) => !isTheRigs(sheet));
  const entry = (sheet) => [
    sheet,
    `${String(sheet.disabled)}|${sheet.media.mediaText}|${sheetText(sheet)}`,
  ];
  const now = () => new Map([...state.roots].flatMap((root) => sheetsOf(root).map(entry)));
  const tell = (sheet) => state.note(sheet.ownerNode, "style sheet change");
  const changedOrNew = (known, next) =>
    [...next].filter(([sheet, text]) => known.get(sheet) !== text).map(([sheet]) => sheet);
  const gone = (known, next) => [...known.keys()].filter((sheet) => !next.has(sheet));
  const compare = (known, next) => {
    for (const sheet of [...changedOrNew(known, next), ...gone(known, next)]) tell(sheet);
  };
  let known = now();
  const look = () => {
    const next = now();
    compare(known, next);
    known = next;
    state.frame(look);
  };
  state.frame(look);
};

/** The counts so far, and what is on the page now whose presence alone is activity. */
export const READ_ACTIVITY = (allow) => {
  const state = globalThis.__webtopsActivity;
  const style = (element) => globalThis.getComputedStyle(element);
  const all = (selector) =>
    [...state.roots].flatMap((root) => [...root.querySelectorAll(selector)]);
  const unwatched = (one) => one.shadowRoot !== null && !state.roots.has(one.shadowRoot);
  // A shadow root the parser made never passed through attachShadow: it is watched from when it is found.
  const watchDeclared = () => {
    const found = all("*").filter(unwatched);
    for (const one of found) state.watch(one.shadowRoot);
    if (found.length > 0) watchDeclared();
  };
  watchDeclared();

  const idOf = (element) => (element.id ? `#${element.id}` : "");
  const classesOf = (element) =>
    [...element.classList]
      .slice(0, 2)
      .map((name) => `.${name}`)
      .join("");
  const nameOf = (element) =>
    element === null ? "the document" : `${element.localName}${idOf(element)}${classesOf(element)}`;
  const covers = (element) => (entry) =>
    (element ?? globalThis.document.documentElement).closest(entry.selector) !== null;
  const ackOf = (element) => {
    const entry = allow.find(covers(element));
    return entry === undefined
      ? null
      : { source: "layers.rendered.motion_allow", reason: entry.reason };
  };
  const said = (element, source) => ({ selector: nameOf(element), source, allow: ackOf(element) });
  const counted = [...state.counts.values()].map((one) => ({
    ...said(one.element, one.source),
    key: one.key,
    attribute: one.attribute,
    count: one.count,
  }));

  const scrollDriven = (one) =>
    globalThis.ScrollTimeline !== undefined && one.timeline instanceof globalThis.ScrollTimeline;
  // A scroll-driven animation moves only when something scrolls, which is counted as a scroll. The rig's caret sheet
  // can start a caret-color transition, which no screenshot of its own could show.
  const runs = (one) =>
    one.playState === "running" && !scrollDriven(one) && one.transitionProperty !== "caret-color";
  const animationName = (one) =>
    one.animationName ?? one.transitionProperty ?? (one.id || "unnamed");
  const targetOf = (one) => (one.effect === null ? null : one.effect.target);
  const animations = () =>
    [...state.roots].flatMap((root) =>
      root
        .getAnimations()
        .filter(runs)
        .map((one) => said(targetOf(one), `animation ${animationName(one)} runs`)),
    );

  const startOf = (animation) => {
    try {
      return animation.getStartTime();
    } catch {
      // No current interval: it has ended, or never begun.
      return Number.POSITIVE_INFINITY;
    }
  };
  const begun = (animation, svg) =>
    !svg.animationsPaused() && startOf(animation) <= svg.getCurrentTime();
  const smilRuns = (animation) =>
    animation.ownerSVGElement !== null && begun(animation, animation.ownerSVGElement);
  const sized = (box) => box.width > 0 && box.height > 0;
  const within = (box) => box.right > 0 && box.bottom > 0 && box.left < globalThis.innerWidth;
  const onScreen = (box) => sized(box) && within(box) && box.top < globalThis.innerHeight;
  const shown = (element) =>
    onScreen(element.getBoundingClientRect()) && style(element).visibility === "visible";
  const playing = (video) => !video.paused && !video.ended;
  const these = (selector, is, source) =>
    all(selector)
      .filter(is)
      .map((one) => said(one, source));

  const caret = () => {
    const now = state.caret();
    return now.blinks ? [said(now.element, "caret blinks")] : [];
  };

  const present = [
    ...animations(),
    ...these(
      "animate, animateTransform, animateMotion, animateColor, set",
      smilRuns,
      "SVG animation runs",
    ),
    ...these("marquee, progress:not([value])", () => true, "moves by itself"),
    ...these("video", playing, "video plays"),
    ...these("iframe, object, embed", shown, "frame content is not watched"),
    ...caret(),
    ...[...state.workers].map((one) => said(one, "canvas is drawn by a worker")),
  ];
  return { counted, present };
};

/**
 * Of these data attributes, the ones no style sheet names, whose writes therefore change no pixel by themselves. When
 * any sheet that styles the page cannot be read, none is: every write counts.
 */
export const UNNAMED_DATA = (names) => {
  const state = globalThis.__webtopsActivity;
  const ruleText = (rule) =>
    rule.styleSheet ? `${rule.cssText}${sheetText(rule.styleSheet)}` : rule.cssText;
  const sheetText = (sheet) => [...sheet.cssRules].map(ruleText).join("\n");
  const rootText = (root) => [
    ...[...root.styleSheets, ...root.adoptedStyleSheets].map(sheetText),
    ...[...root.querySelectorAll("[style]")].map((one) => one.getAttribute("style")),
  ];
  const styles = () => {
    try {
      return [...state.roots].flatMap(rootText).join("\n");
    } catch {
      return undefined;
    }
  };
  const css = styles();
  const NAMESPACE = String.raw`(?:(?:[\w-]+|\*)?\|)?`;
  const isNamed = (name) =>
    new RegExp(String.raw`(?:\[|attr\()\s*${NAMESPACE}${name}(?![\w-])`, "iu").test(css);
  // A name CSS would have to escape could be spelled some other way, so it is taken as named.
  const plain = (name) => /^data-[a-z0-9_-]+$/u.test(name);
  return css === undefined ? [] : names.filter((name) => plain(name) && !isNamed(name));
};

/** The images on the page that move by themselves, or that cannot be read to tell. */
export const MOVING_IMAGES = async (allow) => {
  const used = new Map();
  const use = (url, element) => {
    if (url && !used.has(url)) used.set(url, element);
  };
  const PROPERTIES = [
    "backgroundImage",
    "borderImageSource",
    "listStyleImage",
    "maskImage",
    "content",
  ];
  const urlsIn = (value) =>
    [...String(value).matchAll(/url\("((?:\\.|[^"\\])*)"\)/gu)].map((found) =>
      found[1].replaceAll(/\\(.)/gu, "$1"),
    );
  const useStyle = (element, pseudo) => {
    const style = globalThis.getComputedStyle(element, pseudo);
    for (const url of PROPERTIES.flatMap((property) => urlsIn(Reflect.get(style, property))))
      use(url, element);
  };
  const SOURCE = {
    img: (one) => one.currentSrc,
    input: (one) => (one.type === "image" ? one.src : ""),
    image: (one) => one.href.baseVal,
    video: (one) => one.poster,
  };
  const sourceOf = (element) =>
    Object.hasOwn(SOURCE, element.localName) ? SOURCE[element.localName](element) : "";
  const useSource = (element) => {
    const source = sourceOf(element);
    if (source) use(new globalThis.URL(source, globalThis.document.baseURI).href, element);
  };
  const useElement = (element) => {
    useSource(element);
    for (const pseudo of [undefined, "::before", "::after"]) useStyle(element, pseudo);
  };
  for (const root of globalThis.__webtopsActivity.roots) {
    for (const element of root.querySelectorAll("*")) useElement(element);
  }

  const inline = (url) => {
    const comma = url.indexOf(",");
    const body = decodeURIComponent(url.slice(comma + 1));
    return url.slice(0, comma).endsWith(";base64")
      ? Uint8Array.from(globalThis.atob(body), (one) => one.charCodeAt(0))
      : new globalThis.TextEncoder().encode(body);
  };
  const fetched = async (url) => {
    const response = await globalThis.fetch(url, { cache: "force-cache" });
    if (!response.ok) throw new Error(String(response.status));
    return new Uint8Array(await response.arrayBuffer());
  };
  const bytesOf = async (url) => (url.startsWith("data:") ? inline(url) : await fetched(url));
  const ascii = (bytes, from, to) => String.fromCharCode(...bytes.subarray(from, to));
  const textOf = (bytes) => new globalThis.TextDecoder().decode(bytes);
  const jpeg = (b) => b[0] === 255 && b[1] === 216;
  const bitmap = (b) => ascii(b, 0, 2) === "BM" || ascii(b, 0, 4) === "\0\0\u0001\0";
  const MAGIC = [
    ["image/gif", (b) => ascii(b, 0, 4) === "GIF8"],
    ["image/png", (b) => ascii(b, 1, 4) === "PNG"],
    ["image/webp", (b) => ascii(b, 0, 4) + ascii(b, 8, 12) === "RIFFWEBP"],
    ["image/avif", (b) => ascii(b, 4, 8) === "ftyp" && /avi[fs]/u.test(ascii(b, 8, 64))],
    ["still", (b) => jpeg(b) || bitmap(b)],
    ["image/svg+xml", (b) => textOf(b).includes("<svg")],
  ];
  // An SVG used as an image runs its own animations and shows its own embedded pictures, unseen by the page.
  const svgMoves = (bytes) =>
    /<(?:[\w-]+:)?(?:animate|animateTransform|animateMotion|animateColor|set)[\s/>]|@keyframes|data:image/iu.test(
      textOf(bytes),
    );
  const frames = async (data, type) => {
    const decoder = new globalThis.ImageDecoder({ data, type, preferAnimation: true });
    await decoder.tracks.ready;
    await decoder.completed;
    return decoder.tracks.selectedTrack.frameCount;
  };
  // A still AVIF has no animated track to prefer; one that says it is a sequence is not taken as still.
  const stillAvif = (bytes, type) => type === "image/avif" && !ascii(bytes, 8, 64).includes("avis");
  const decodedMoves = async (bytes, type) => {
    try {
      return (await frames(bytes, type)) > 1;
    } catch (error) {
      if (stillAvif(bytes, type)) return false;
      throw error;
    }
  };
  const READS = { still: () => false, "image/svg+xml": svgMoves };
  const moves = async (bytes) => {
    const [type] = MAGIC.find(([, is]) => is(bytes)) ?? ["unknown"];
    return Object.hasOwn(READS, type) ? READS[type](bytes) : await decodedMoves(bytes, type);
  };
  const unread = (url) =>
    /\.(?:jpe?g|bmp)(?:[?#]|$)/iu.test(url) ? null : "image cannot be read to tell if it moves";
  const verdictOf = async (url) => {
    try {
      return (await moves(await bytesOf(url))) ? "animated image" : null;
    } catch {
      return unread(url);
    }
  };
  const ackOf = (element) => {
    const entry = allow.find((one) => element.closest(one.selector) !== null);
    return entry === undefined
      ? null
      : { source: "layers.rendered.motion_allow", reason: entry.reason };
  };
  const described = async ([url, element]) => {
    const source = await verdictOf(url);
    if (source === null) return [];
    const id = element.id ? `#${element.id}` : "";
    return [{ selector: `${element.localName}${id}`, source, allow: ackOf(element) }];
  };
  return (await Promise.all([...used].map(described))).flat();
};

const hasClosedRoot = (node) =>
  (node.shadowRoots ?? []).some((root) => root.shadowRootType === "closed");
const under = (node) => [...(node.children ?? []), ...(node.shadowRoots ?? [])];
/** The hosts of closed shadow roots the browser knows of, at any depth. */
const closedHostsIn = (node) => [
  ...(hasClosedRoot(node) ? [node.nodeId] : []),
  ...under(node).flatMap(closedHostsIn),
];

/** Whether the closed root on this host was made by script, and so watched. */
async function isWatched(session, nodeId) {
  const { object } = await session.send("DOM.resolveNode", { nodeId });
  const asked = await session.send("Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration:
      "function () { return globalThis.__webtopsActivity.closedHosts.has(this); }",
    returnByValue: true,
  });
  return asked.result.value === true;
}

const DECLARED = {
  selector: "the document",
  source: "a declared closed shadow root is not watched",
  allow: null,
};

/** A closed root the parser made is out of script's reach, so nothing in one is watched: its presence counts. */
async function declaredClosed(page) {
  const session = await page.context().newCDPSession(page);
  try {
    const { root } = await session.send("DOM.getDocument", { depth: -1, pierce: true });
    const watched = await Promise.all(
      closedHostsIn(root).map((nodeId) => isWatched(session, nodeId)),
    );
    return watched.includes(false) ? [DECLARED] : [];
  } finally {
    await session.detach();
  }
}

/** The samples the last four steps join: this many from the end. */
const TRAILING_SAMPLES = 5;
/** How many a block lists: those nothing allows come first, so a cap never hides one. */
const LISTED = 20;
const ATTRIBUTE = "attribute change";

/** The sample after which a canvas's first paint is over: its draws count from the third step. */
const PAINT_SAMPLE = 2;
const DRAWS = /^draws \(/u;
const baseline = (read) => new Map(read.counted.map((one) => [one.key, one.count]));
/** What counted more at the last sample than where it began: the last four steps, and for draws on a canvas, steps 3 on. */
function grew(reads) {
  const trailing = baseline(reads.at(-TRAILING_SAMPLES));
  const painted = baseline(reads[PAINT_SAMPLE]);
  const since = (one) => (DRAWS.test(one.source) ? painted : trailing).get(one.key) ?? 0;
  return reads.at(-1).counted.filter((one) => one.count > since(one));
}

/** The counted changes that can reach a pixel: a write of a data attribute no style sheet names cannot. */
async function reaching(page, counted) {
  const written = counted.filter((one) => one.source === ATTRIBUTE).map((one) => one.attribute);
  const unnamed = new Set(await page.evaluate(UNNAMED_DATA, [...new Set(written)]));
  return counted.filter((one) => !(one.source === ATTRIBUTE && unnamed.has(one.attribute)));
}

const named = (one) => ({
  selector: one.selector,
  source: one.attribute ? `${one.source} (${one.attribute})` : one.source,
  allow: one.allow,
});

const allowed = (one) => Number(one.allow !== null);
const identity = (one) => `${one.selector}|${one.source}|${String(allowed(one))}`;

/** Each thing once, those nothing allows first. */
function listed(found) {
  const once = new Map(found.map((one) => [identity(one), one]));
  return [...once.values()].sort((one, other) => allowed(one) - allowed(other)).slice(0, LISTED);
}

/** What went on into the last four steps of the window, from its samples' readings (WEB_TOPS.md section 7). */
export async function trailingActivity(page, reads, motionAllow) {
  const counted = await reaching(page, grew(reads));
  const present = reads.slice(-TRAILING_SAMPLES).flatMap((one) => one.present);
  const images = await page.evaluate(MOVING_IMAGES, motionAllow);
  const declared = await declaredClosed(page);
  return listed([...counted, ...present, ...images, ...declared].map(named));
}

/** Uneven on purpose, and the same every run: a change with a period near one step cannot sit on one phase of all. */
export const MOTION_STEPS = [183, 217, 191, 229, 177, 223, 197, 211, 173, 199];
