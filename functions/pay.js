/**
 * Cloudflare Pages Function: /pay
 *
 * 「支微二合一收款码」的跳转页：合并码扫码后打开
 *   GET /pay?wx=<encodeURIComponent(微信收款码内容)>&ali=<encodeURIComponent(支付宝收款码内容)>
 * 根据扫码 App 的 UA 自动跳到对应收款链接：
 *   - 微信内（MicroMessenger）→ 微信收款链接（wxp:// / weixin:// 或微信支付域名）
 *   - 支付宝内（AlipayClient）  → 支付宝收款链接（alipays:// 或支付宝域名）
 *   - 系统相机 / 浏览器         → 提示用微信或支付宝「扫一扫」，并给出手动按钮
 *
 * 只允许跳转到微信 / 支付宝的收款链接，避免被当成任意 URL 的开放重定向。
 * 本端点不落库、不记录参数，Cache-Control: no-store。
 */

const WX_HOST_RE = /(^|\.)(tenpay\.com|weixin\.qq\.com|wechat\.com|wx\.qq\.com)$/i;
const ALI_HOST_RE = /(^|\.)(alipay\.com|alipayobjects\.com|alipaydna\.com)$/i;

function cleanParam(value) {
    if (typeof value !== "string") return "";
    var v = value.trim();
    if (!v || v.length > 4096) return "";
    // 拒绝控制字符（含换行），避免响应头 / HTML 被注入
    if (/[\u0000-\u001f\u007f]/.test(v)) return "";
    return v;
}

function isAllowedWx(value) {
    if (!value) return false;
    if (/^(wxp|weixin):\/\/[^\s]+$/i.test(value)) return true;
    try {
        var u = new URL(value);
        if (u.protocol !== "https:" && u.protocol !== "http:") return false;
        if (u.username || u.password) return false;
        return WX_HOST_RE.test(u.hostname);
    } catch (e) {
        return false;
    }
}

function isAllowedAli(value) {
    if (!value) return false;
    if (/^alipays?:\/\/[^\s]+$/i.test(value)) return true;
    try {
        var u = new URL(value);
        if (u.protocol !== "https:" && u.protocol !== "http:") return false;
        if (u.username || u.password) return false;
        return ALI_HOST_RE.test(u.hostname);
    } catch (e) {
        return false;
    }
}

function isCustomScheme(target) {
    return /^(wxp|weixin|alipays?):\/\//i.test(target);
}

function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (c) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
}

function escapeJs(str) {
    return JSON.stringify(str)
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/&/g, "\\u0026")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");
}

const SECURITY_HEADERS = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"
};

function htmlResponse(html, status) {
    return new Response(html, {
        status: status || 200,
        headers: Object.assign({ "Content-Type": "text/html; charset=utf-8" }, SECURITY_HEADERS)
    });
}

function pageShell(title, bodyHtml, scriptHtml) {
    return (
        '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
        '<meta name="robots" content="noindex,nofollow">' +
        "<title>" + escapeHtml(title) + "</title>" +
        "<style>" +
        "*{box-sizing:border-box}" +
        "html,body{margin:0;min-height:100%;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif}" +
        "body{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:22px 18px;" +
        "background:radial-gradient(circle at 8% 0%,rgba(7,193,96,.16),transparent 42%),radial-gradient(circle at 100% 10%,rgba(22,119,255,.18),transparent 46%),#eef4fb;color:#1c2740}" +
        ".card{width:100%;max-width:430px;background:#fff;border:1px solid #e0e9f7;border-radius:20px;padding:24px 20px 20px;text-align:center;box-shadow:0 18px 50px rgba(28,64,128,.16)}" +
        ".logo{width:58px;height:58px;margin:0 auto 12px;border-radius:18px;background:linear-gradient(135deg,#07c160,#1677ff);display:flex;align-items:center;justify-content:center}" +
        ".logo svg{display:block}" +
        "h1{font-size:20px;margin:0 0 8px;letter-spacing:.3px}" +
        ".desc{font-size:13.5px;line-height:1.7;color:#60718c;margin:0 0 18px}" +
        ".btn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;margin:9px 0 0;padding:13px 16px;border-radius:12px;font-size:15px;font-weight:700;text-decoration:none;color:#fff}" +
        ".btn.wx{background:#07c160}" +
        ".btn.ali{background:#1677ff}" +
        ".tip{margin:14px 0 0;font-size:12px;line-height:1.65;color:#8b9ab0}" +
        ".spinner{width:30px;height:30px;margin:4px auto 14px;border:3px solid #e4ebf6;border-top-color:#2f6bff;border-radius:50%;animation:spin .8s linear infinite}" +
        "@keyframes spin{to{transform:rotate(360deg)}}" +
        ".fallback{display:none;margin-top:14px}" +
        ".show-fallback .fallback{display:block}" +
        ".show-fallback .waiting{display:none}" +
        ".icon-ok{width:46px;height:46px;margin:0 auto 12px;border-radius:50%;background:#fff3df;color:#c97a00;display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:800}" +
        "</style></head><body><div class=\"card\">" +
        '<div class="logo"><svg viewBox="0 0 48 48" width="34" height="34" aria-hidden="true">' +
        '<rect x="2" y="2" width="44" height="44" rx="13" fill="rgba(255,255,255,.2)"/>' +
        '<rect x="10" y="10" width="11" height="11" rx="2.5" fill="#fff"/><rect x="27" y="10" width="11" height="11" rx="2.5" fill="#fff"/>' +
        '<rect x="10" y="27" width="11" height="11" rx="2.5" fill="#fff"/>' +
        '<rect x="13" y="13" width="5" height="5" rx="1" fill="#07c160"/><rect x="30" y="13" width="5" height="5" rx="1" fill="#07c160"/>' +
        '<rect x="13" y="30" width="5" height="5" rx="1" fill="#07c160"/><rect x="27" y="27" width="5" height="5" rx="1" fill="#fff"/>' +
        "</svg></div>" +
        bodyHtml +
        "</div>" +
        (scriptHtml ? "<script>" + scriptHtml + "</script>" : "") +
        "</body></html>"
    );
}

function errorPage(message, status) {
    var html = pageShell(
        "收款码暂时无法使用",
        '<div class="icon-ok">!</div>' +
        "<h1>收款码暂时无法使用</h1>" +
        '<p class="desc">' + escapeHtml(message) + "</p>" +
        '<p class="tip">请向商家重新获取收款码，或直接使用微信 / 支付宝的「收付款」页面付款。</p>'
    );
    return htmlResponse(html, status);
}

function appRedirectPage(title, appName, color, target) {
    var targetJs = escapeJs(target);
    var targetAttr = escapeHtml(target);
    var body =
        "<h1>正在打开" + escapeHtml(appName) + "收款</h1>" +
        '<p class="desc">如果页面没有自动跳转，请点击下方按钮继续付款。</p>' +
        '<div class="waiting"><div class="spinner" style="border-top-color:' + color + '"></div>' +
        '<p class="tip">正在跳转到' + escapeHtml(appName) + "收款页…</p></div>" +
        '<div class="fallback">' +
        '<a class="btn ' + (color === "#07c160" ? "wx" : "ali") + '" href="' + targetAttr + '">继续打开' + escapeHtml(appName) + "收款</a>" +
        '<p class="tip">付款前请核对收款人信息。若无法打开，请返回改用' + escapeHtml(appName) + "「扫一扫」重新扫码。</p></div>";
    var script =
        "(function(){var t=" + targetJs + ";try{window.location.replace(t);}catch(e){}" +
        "setTimeout(function(){document.documentElement.className='show-fallback';},1400);" +
        "document.addEventListener('visibilitychange',function(){if(!document.hidden){setTimeout(function(){document.documentElement.className='show-fallback';},600);}});})();";
    return pageShell(title, body, script);
}

function landingPage(wxTarget, aliTarget) {
    var body =
        "<h1>支微二合一收款码</h1>" +
        '<p class="desc">请使用 <b style="color:#078d48">微信扫一扫</b> 或 <b style="color:#1677ff">支付宝扫一扫</b> 扫描商家的收款码，即可自动打开对应 App 的付款页。</p>' +
        '<a class="btn wx" href="' + escapeHtml(wxTarget) + '">打开微信收款</a>' +
        '<a class="btn ali" href="' + escapeHtml(aliTarget) + '">打开支付宝收款</a>' +
        '<p class="tip">在微信内扫码会自动进入微信收款，在支付宝内扫码会自动进入支付宝收款。<br>付款前请确认收款人信息，以实际到账为准。</p>';
    return pageShell("支微二合一收款码", body, "");
}

export async function onRequest(context) {
    var request = context.request;
    if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", {
            status: 405,
            headers: Object.assign({ "Content-Type": "text/plain; charset=utf-8", Allow: "GET, HEAD" }, SECURITY_HEADERS)
        });
    }

    var url = new URL(request.url);
    var wx = cleanParam(url.searchParams.get("wx") || "");
    var ali = cleanParam(url.searchParams.get("ali") || "");

    if (!wx && !ali) {
        return errorPage("缺少收款码参数，无法跳转。", 400);
    }
    if (wx && !isAllowedWx(wx)) {
        return errorPage("微信收款码内容无法识别，可能不是有效的微信收款链接。", 400);
    }
    if (ali && !isAllowedAli(ali)) {
        return errorPage("支付宝收款码内容无法识别，可能不是有效的支付宝收款链接。", 400);
    }
    if (!wx || !ali) {
        return errorPage("这个合并码缺少微信或支付宝其中一方的收款码，暂时无法自动区分跳转。", 400);
    }

    var ua = request.headers.get("user-agent") || "";
    var isWechat = /MicroMessenger/i.test(ua);
    var isAlipay = /AlipayClient/i.test(ua);

    if (isWechat && !isAlipay) {
        if (isCustomScheme(wx)) {
            if (request.method === "HEAD") return new Response(null, { status: 200, headers: SECURITY_HEADERS });
            return htmlResponse(appRedirectPage("正在打开微信收款", "微信", "#07c160", wx), 200);
        }
        return new Response(null, {
            status: 302,
            headers: Object.assign({ Location: wx }, SECURITY_HEADERS)
        });
    }

    if (isAlipay && !isWechat) {
        if (isCustomScheme(ali)) {
            if (request.method === "HEAD") return new Response(null, { status: 200, headers: SECURITY_HEADERS });
            return htmlResponse(appRedirectPage("正在打开支付宝收款", "支付宝", "#1677ff", ali), 200);
        }
        return new Response(null, {
            status: 302,
            headers: Object.assign({ Location: ali }, SECURITY_HEADERS)
        });
    }

    if (request.method === "HEAD") return new Response(null, { status: 200, headers: SECURITY_HEADERS });
    return htmlResponse(landingPage(wx, ali), 200);
}
