#!/usr/bin/env node
/**
 * 自动更新法定节假日数据：pages/libs/tool-holidays-cn.js
 *
 * 数据源：NateScarlet/holiday-cn（每年国务院办公厅发布次年放假通知后同步更新 {year}.json）
 *   主源  https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/{year}.json
 *   镜像  https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/{year}.json
 *
 * 用法：
 *   node scripts/update-holidays.mjs            仅补齐缺失年份（定时任务用）
 *   node scripts/update-holidays.mjs --refresh  用数据源重建所有年份（已存在也覆盖）
 *   node scripts/update-holidays.mjs --dry-run  只打印将要发生的变更，不写文件
 *
 * 只读写 YEAR_PLANS_START / YEAR_PLANS_END 标记之间的内容，文件其余部分保持不动。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_FILE = path.join(ROOT, "pages/libs/tool-holidays-cn.js");
const HTML_FILES = ["pages/日历工具.html", "index.html"];
const SOURCES = [
    (y) => `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${y}.json`,
    (y) => `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${y}.json`,
];
const START_MARK = "/* YEAR_PLANS_START */";
const END_MARK = "/* YEAR_PLANS_END */";

const argv = new Set(process.argv.slice(2));
const REFRESH = argv.has("--refresh");
const DRY_RUN = argv.has("--dry-run");

/** holiday-cn 的节日名 -> 站点展示用的简称（与历史数据风格一致：清明/端午/中秋/国庆，劳动节保留） */
const NAME_MAP = {
    "元旦": "元旦",
    "春节": "春节",
    "清明节": "清明",
    "劳动节": "劳动节",
    "端午节": "端午",
    "中秋节": "中秋",
    "国庆节": "国庆",
};

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function normalizeName(raw) {
    return String(raw || "")
        .split(/[、,，/]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => NAME_MAP[s] || s.replace(/节$/, ""))
        .join("");
}

function addDays(ymd, delta) {
    const p = ymd.split("-").map(Number);
    const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + delta));
    const pad = (n) => (n < 10 ? "0" + n : String(n));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function toPlan(json, year) {
    if (!json || json.year !== year || !Array.isArray(json.days) || json.days.length === 0) {
        throw new Error(`数据格式异常（year=${year}）`);
    }
    const seen = new Set();
    const entries = json.days
        .map((d) => {
            if (!d || !YMD_RE.test(d.date || "")) throw new Error(`非法日期: ${JSON.stringify(d)}`);
            if (!d.date.startsWith(year + "-")) throw new Error(`日期不在 ${year} 年: ${d.date}`);
            if (seen.has(d.date)) throw new Error(`日期重复: ${d.date}`);
            seen.add(d.date);
            const name = normalizeName(d.name);
            if (!name) throw new Error(`缺少节日名: ${d.date}`);
            return { date: d.date, name, isOffDay: d.isOffDay === true };
        })
        .sort((a, b) => a.date.localeCompare(b.date));

    // 连续且同名的放假日记为一个假期区间
    const holidays = [];
    for (const e of entries) {
        if (!e.isOffDay) continue;
        const last = holidays[holidays.length - 1];
        if (last && last.name === e.name && addDays(last.end, 1) === e.date) {
            last.end = e.date;
        } else {
            holidays.push({ start: e.date, end: e.date, name: e.name });
        }
    }
    const workdays = entries.filter((e) => !e.isOffDay).map((e) => e.date);

    // 写入前校验，数据源异常时拒绝覆盖
    if (holidays.length < 3) throw new Error(`节假日数量异常（${holidays.length} 个），拒绝写入`);
    const offSet = new Set();
    for (const h of holidays) {
        if (h.start > h.end) throw new Error(`区间倒置: ${h.start}~${h.end}`);
        for (let cur = h.start; cur <= h.end; cur = addDays(cur, 1)) offSet.add(cur);
    }
    for (const w of workdays) {
        if (offSet.has(w)) throw new Error(`调休上班日落在假期内: ${w}`);
    }
    return { holidays, workdays };
}

async function fetchYear(year) {
    let lastErr = null;
    let all404 = true;
    for (const src of SOURCES) {
        const url = src(year);
        try {
            const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
            if (res.status === 404) {
                lastErr = new Error(`404 ${url}`);
                continue;
            }
            all404 = false;
            if (!res.ok) {
                lastErr = new Error(`HTTP ${res.status} ${url}`);
                continue;
            }
            const json = await res.json();
            return { status: "ok", plan: toPlan(json, year) };
        } catch (err) {
            all404 = false;
            lastErr = err;
        }
    }
    if (all404) return { status: "missing" };
    throw new Error(`${year} 年数据获取失败: ${lastErr ? lastErr.message : "unknown"}`);
}

function renderBlock(plans) {
    const years = Object.keys(plans)
        .map(Number)
        .sort((a, b) => a - b);
    if (years.length === 0) throw new Error("YEAR_PLANS 为空");
    const lines = [];
    lines.push("    " + START_MARK);
    lines.push(
        `    /** 国务院公布的放假 / 调休安排（${years[0]}–${years[years.length - 1]}，由 scripts/update-holidays.mjs 自动维护） */`
    );
    lines.push("    var YEAR_PLANS = {");
    years.forEach((year, yi) => {
        const plan = plans[year];
        lines.push(`        ${year}: {`);
        lines.push("            holidays: [");
        plan.holidays.forEach((h, i) => {
            const comma = i === plan.holidays.length - 1 ? "" : ",";
            lines.push(`                { start: "${h.start}", end: "${h.end}", name: "${h.name}" }${comma}`);
        });
        lines.push("            ],");
        lines.push(`            workdays: [${plan.workdays.map((d) => `"${d}"`).join(", ")}]`);
        lines.push("        }" + (yi === years.length - 1 ? "" : ","));
    });
    lines.push("    };");
    lines.push("    " + END_MARK);
    return lines.join("\n");
}

function beijingNow() {
    return new Date(Date.now() + 8 * 3600 * 1000);
}

async function main() {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    const eol = raw.includes("\r\n") ? "\r\n" : "\n";
    const src = raw.replace(/\r\n/g, "\n");

    const regionRe = /^[ \t]*\/\* YEAR_PLANS_START \*\/[\s\S]*?^[ \t]*\/\* YEAR_PLANS_END \*\/[ \t]*$/m;
    const regionMatch = src.match(regionRe);
    if (!regionMatch) throw new Error("找不到 YEAR_PLANS_START / YEAR_PLANS_END 标记，请先检查数据文件");
    const litMatch = regionMatch[0].match(/var YEAR_PLANS = (\{[\s\S]*\});/);
    if (!litMatch) throw new Error("标记区间内找不到 YEAR_PLANS 对象");
    const plans = new Function(`"use strict"; return (${litMatch[1]});`)();

    const baseYear = beijingNow().getUTCFullYear();
    const wantYears = new Set();
    if (REFRESH) {
        // 只重建当年及以后，避免用数据源覆盖已核对过的历史年份
        Object.keys(plans)
            .map(Number)
            .filter((y) => y >= baseYear)
            .forEach((y) => wantYears.add(y));
    }
    for (let y = baseYear; y <= baseYear + 2; y++) {
        if (REFRESH || !plans[y]) wantYears.add(y);
    }

    const changes = [];
    let failed = false;
    for (const year of [...wantYears].sort((a, b) => a - b)) {
        try {
            const r = await fetchYear(year);
            if (r.status === "missing") {
                console.log(`[跳过] ${year} 年放假安排尚未发布（数据源 404）`);
                continue;
            }
            const before = plans[year] ? JSON.stringify(plans[year]) : null;
            const after = JSON.stringify(r.plan);
            if (before === after) {
                console.log(`[无变化] ${year} 年`);
                continue;
            }
            plans[year] = r.plan;
            changes.push(
                `${before ? "更新" : "新增"} ${year} 年（${r.plan.holidays.length} 个假期，${r.plan.workdays.length} 个调休上班日）`
            );
        } catch (err) {
            failed = true;
            console.error(`[失败] ${err.message}`);
        }
    }

    if (changes.length === 0) {
        console.log("节假日数据已是最新，无需改动。");
        process.exitCode = failed ? 1 : 0;
        return;
    }

    const block = renderBlock(plans);
    const nextSrc = src.replace(regionRe, () => block);
    // 语法自检：只编译不执行
    new Function("window", nextSrc);

    const now = beijingNow();
    const pad = (n) => (n < 10 ? "0" + n : String(n));
    const ver = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;

    if (DRY_RUN) {
        console.log("将发生以下变更（--dry-run 不写文件）：");
        changes.forEach((c) => console.log("  - " + c));
        return;
    }

    fs.writeFileSync(DATA_FILE, nextSrc.replace(/\n/g, eol), "utf8");
    console.log(`已更新 ${path.relative(ROOT, DATA_FILE)}：`);
    changes.forEach((c) => console.log("  - " + c));

    for (const rel of HTML_FILES) {
        const file = path.join(ROOT, rel);
        if (!fs.existsSync(file)) continue;
        const hRaw = fs.readFileSync(file, "utf8");
        const hNew = hRaw.replace(/(tool-holidays-cn\.js\?v=)\d+/g, `$1${ver}`);
        if (hNew !== hRaw) {
            fs.writeFileSync(file, hNew, "utf8");
            console.log(`  已更新缓存版本 ${rel} -> v=${ver}`);
        }
    }

    if (failed) process.exitCode = 1;
}

main().catch((err) => {
    console.error("更新失败：" + (err && err.stack ? err.stack : err));
    process.exit(1);
});
