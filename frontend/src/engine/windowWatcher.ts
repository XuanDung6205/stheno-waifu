import { listen, type UnlistenFn } from "@tauri-apps/api/event";

const BROWSER_SUFFIX_RE =
    /\s*-\s*(Google Chrome|Microsoft Edge|Mozilla Firefox|Brave|Cốc Cốc|Opera)$/i;
const UNREAD_PREFIX_RE = /^\(\d+\+?\)\s+/;

export type BrowserSite =
    | "youtube"
    | "gemini"
    | "facebook"
    | "github"
    | "tiktok"
    | "docs"
    | "none";

export interface ActiveWindowInfo {
    exe: string;
    title: string;
    idle_sec: number;
    is_private: boolean;
}

export type ActivityKind =
    | "coding"
    | "editing"
    | "gaming"
    | "video"
    | "browsing"
    | "private"
    | "idle"
    | "other";

const BROWSER_EXES = new Set([
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
    "brave.exe",
    "opera.exe",
    "browser.exe", // Cốc Cốc
]);

export function cleanBrowserTitle(title: string): string {
    return title
        .replace(BROWSER_SUFFIX_RE, "")
        .replace(UNREAD_PREFIX_RE, "")
        .trim();
}

export function detectBrowserSite(title: string): BrowserSite {
    const t = cleanBrowserTitle(title).toLowerCase();
    if (t.includes("youtube")) return "youtube";
    if (t.includes("gemini")) return "gemini";
    if (t.includes("facebook")) return "facebook";
    if (t.includes("github")) return "github";
    if (t.includes("tiktok")) return "tiktok";
    if (t.includes("stackoverflow") || t.includes("mdn")) return "docs";
    return "none";
}

export function classifyActivity(info: ActiveWindowInfo): ActivityKind {
    if (info.is_private) return "private";

    const exe = info.exe.toLowerCase();
    const isBrowser = BROWSER_EXES.has(exe);

    // Ưu tiên YouTube trước mốc idle để đang xem video không bị chuyển sang ngủ gật
    if (isBrowser && cleanBrowserTitle(info.title).toLowerCase().includes("youtube")) {
        return "video";
    }

    if (info.idle_sec >= 180) return "idle";

    if (
        exe === "code.exe" ||
        exe === "idea64.exe" ||
        exe === "devenv.exe" ||
        exe === "windowsterminal.exe" ||
        exe === "powershell.exe"
    ) {
        return "coding";
    }

    if (exe === "capcut.exe") return "editing";

    if (
        exe.includes("wotblitz") ||
        exe.includes("wuthering") ||
        exe.includes("client-win64-shipping") ||
        exe.includes("gf2")
    ) {
        return "gaming";
    }

    if (isBrowser) {
        return "browsing";
    }

    return "other";
}

export interface WindowWatcherOptions {
    /** Thời gian ở lại tối thiểu trước khi kích hoạt phản ứng đổi app/tab (ms) */
    dwellMs?: number;
    /** Cooldown tối thiểu giữa 2 lần phát phản ứng cùng loại (ms) */
    cooldownMs?: number;
    /** Log mọi lần đổi cửa sổ ra Console để soi đúng tên .exe và site */
    debug?: boolean;
    onChange: (info: ActiveWindowInfo, kind: ActivityKind, site: BrowserSite) => void;
}

export function startWindowWatcher(options: WindowWatcherOptions): () => void {
    const dwellMs = options.dwellMs ?? 6000;
    const cooldownMs = options.cooldownMs ?? 45000;

    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    let dwellTimer: number | null = null;
    let lastStateKey: string | null = null;
    let pendingStateKey: string | null = null;
    let pendingInfo: ActiveWindowInfo | null = null;
    let pendingKind: ActivityKind = "other";
    let pendingSite: BrowserSite = "none";
    const lastReactedAt = new Map<string, number>();

    const clearPending = () => {
        if (dwellTimer !== null) {
            window.clearTimeout(dwellTimer);
            dwellTimer = null;
        }
        pendingStateKey = null;
        pendingInfo = null;
    };

    listen<ActiveWindowInfo>("stheno://active-window", (event) => {
        const info = event.payload;
        const kind = classifyActivity(info);
        const site: BrowserSite =
            kind === "browsing" || kind === "video"
                ? detectBrowserSite(info.title)
                : "none";
        const stateKey = site !== "none" ? `${kind}:${site}` : kind;

        if (options.debug) {
            console.info("[Stheno Window]", kind, site, info);
        }

        // Quay lại từ trạng thái idle thì phản ứng ngay (không chờ dwell)
        if (lastStateKey === "idle" && kind !== "idle") {
            clearPending();
            lastStateKey = stateKey;
            lastReactedAt.set(stateKey, Date.now());
            options.onChange(info, kind, site);
            return;
        }

        // Trùng trạng thái hiện tại (vd: "(2) Facebook" -> "Facebook"): huỷ timer chờ nếu có
        if (stateKey === lastStateKey) {
            clearPending();
            return;
        }

        // Đang đếm dwell cho cùng stateKey (title đổi số thông báo): cập nhật info mới, không reset timer
        if (stateKey === pendingStateKey && dwellTimer !== null) {
            pendingInfo = info;
            pendingKind = kind;
            pendingSite = site;
            return;
        }

        clearPending();
        pendingStateKey = stateKey;
        pendingInfo = info;
        pendingKind = kind;
        pendingSite = site;

        dwellTimer = window.setTimeout(() => {
            if (disposed || !pendingInfo || !pendingStateKey) return;

            const finalKey = pendingStateKey;
            const finalInfo = pendingInfo;
            const finalKind = pendingKind;
            const finalSite = pendingSite;
            clearPending();

            if (finalKey === lastStateKey) return;
            lastStateKey = finalKey;

            const now = Date.now();
            const prev = lastReactedAt.get(finalKey) ?? 0;
            if (now - prev < cooldownMs) return;

            lastReactedAt.set(finalKey, now);
            options.onChange(finalInfo, finalKind, finalSite);
        }, dwellMs);
    }).then((fn) => {
        // Phòng trường hợp React StrictMode unmount trước khi Promise resolve
        if (disposed) {
            fn();
        } else {
            unlisten = fn;
        }
    });

    return () => {
        disposed = true;
        clearPending();
        unlisten?.();
    };
}