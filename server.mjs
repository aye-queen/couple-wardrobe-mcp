#!/usr/bin/env node
/**
 * Couple Wardrobe MCP (v2.1.0)
 * 纯 Node.js（>=20）零第三方依赖：
 * - 双人衣橱 PWA 网页（四大主格 + 折叠分类抽屉 + 四季多选 + 原地无损换图 + 多图批量入库 + 抽一套/手挑）
 * - 完整 Streamable HTTP MCP 服务端（支持 AI 肉眼直看 Base64 原图）
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ---- 零依赖加载 .env ----
function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!(k in process.env)) process.env[k] = v;
  }
}
loadDotEnv(path.join(__dirname, ".env"));

const VERSION = "2.1.0";
const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 18081);
const API_KEY = (process.env.WARDROBE_API_KEY || "").trim();
const MCP_KEY = (process.env.WARDROBE_MCP_KEY || "").trim();
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://${HOST}:${PORT}`).replace(/\/+$/, "");
const DATA_DIR = path.resolve(__dirname, process.env.WARDROBE_DATA_DIR || "./data");
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const DB_FILE = path.join(DATA_DIR, "wardrobe.json");
const PUBLIC_DIR = path.join(__dirname, "public");

if (!API_KEY || API_KEY === "change-me-to-your-web-password") {
  console.error("[ERROR] 请先在 .env 中设置安全的 WARDROBE_API_KEY！");
  process.exit(1);
}
if (MCP_KEY && (MCP_KEY === API_KEY || MCP_KEY.length < 16)) {
  console.error("[ERROR] WARDROBE_MCP_KEY 必须至少 16 位且不能与 WARDROBE_API_KEY 相同！");
  process.exit(1);
}

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// ---- 加载配置（优先 config.local.json，否则 config.example.json）----
function loadConfig() {
  const localCfg = path.join(__dirname, "config.local.json");
  const exampleCfg = path.join(__dirname, "config.example.json");
  const chosen = fs.existsSync(localCfg) ? localCfg : exampleCfg;
  return JSON.parse(fs.readFileSync(chosen, "utf8"));
}
const CONFIG = loadConfig();
const ROLES = Object.fromEntries(CONFIG.roles.map((r) => [r.id, r.name]));
const GROUPS = Object.fromEntries((CONFIG.groups || []).map((g) => [g.id, g]));
const CATEGORIES = Object.fromEntries(CONFIG.categories.map((c) => [c.id, c]));
const VALID_SEASONS = new Set(["spring", "summer", "autumn", "winter", "all"]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function getPublicBasePath() {
  try {
    const p = new URL(PUBLIC_URL).pathname.replace(/\/+$/, "");
    return p === "/" ? "" : p;
  } catch {
    return "";
  }
}

// ---- 数据存储（原子写入 JSON）----
function loadDb() {
  if (!fs.existsSync(DB_FILE)) {
    const init = { items: [], history: [], readReceipts: {} };
    saveDb(init);
    return init;
  }
  const db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  if (!Array.isArray(db.items)) db.items = [];
  if (!Array.isArray(db.history)) db.history = [];
  if (!db.readReceipts || typeof db.readReceipts !== "object") db.readReceipts = {};
  return db;
}

function saveDb(db) {
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), "utf8");
  fs.renameSync(tmp, DB_FILE);
}

function nowIso() {
  return new Date().toISOString();
}

function uid() {
  return crypto.randomBytes(16).toString("hex");
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function normalizeSeasons(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return ["all"];
  const list = [...new Set(raw.filter((s) => VALID_SEASONS.has(s)))];
  if (!list.length) return ["all"];
  if (list.includes("all") && list.length > 1) return list.filter((s) => s !== "all");
  return list;
}

function detectImageType(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: ".jpg", mime: "image/jpeg" };
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: ".png", mime: "image/png" };
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return { ext: ".webp", mime: "image/webp" };
  if (buf.length >= 6 && (buf.toString("ascii", 0, 6) === "GIF87a" || buf.toString("ascii", 0, 6) === "GIF89a")) return { ext: ".gif", mime: "image/gif" };
  return null;
}

function saveBase64Image(b64) {
  if (!b64) return null;
  const clean = String(b64).replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "").trim();
  const buf = Buffer.from(clean, "base64");
  if (!buf.length || buf.length > MAX_IMAGE_BYTES) {
    throw httpErr(422, "图片为空或超过 5 MB 上限");
  }
  const info = detectImageType(buf);
  if (!info) throw httpErr(422, "仅支持 JPG / PNG / WebP / GIF 格式图片");
  const filename = uid() + info.ext;
  fs.writeFileSync(path.join(UPLOADS_DIR, filename), buf);
  return filename;
}

function httpErr(status, detail) {
  const e = new Error(detail);
  e.status = status;
  return e;
}

function mediaUrl(filename) {
  return filename ? `${PUBLIC_URL}/api/media/${filename}` : null;
}

function isEnabled(item) {
  const cat = CATEGORIES[item.category];
  return Boolean(cat && ROLES[item.owner] && cat.owners.includes(item.owner));
}

function formatItem(item) {
  const cat = CATEGORIES[item.category];
  const grpId = cat ? cat.group || "outfit" : "outfit";
  const grp = GROUPS[grpId];
  return {
    id: item.id,
    name: item.name,
    owner: item.owner,
    owner_name: ROLES[item.owner] || item.owner,
    category: item.category,
    category_name: cat ? cat.name : item.category,
    group: grpId,
    group_name: grp ? grp.name : grpId,
    added_by: item.added_by,
    description: item.description || "",
    seasons: normalizeSeasons(item.seasons),
    image_file: item.image_file || null,
    image_url: mediaUrl(item.image_file),
    created_at: item.created_at,
    use_count: item.use_count || 0,
    last_used_at: item.last_used_at || null,
    enabled: isEnabled(item),
    notes_count: (item.notes || []).length,
  };
}

function validateCategory(category, owner) {
  if (!ROLES[owner]) throw httpErr(422, "角色不存在，请先读取配置");
  const cat = CATEGORIES[category];
  if (!cat) throw httpErr(422, "分类不存在，请先读取配置");
  if (!cat.owners.includes(owner)) throw httpErr(422, "该角色不能拥有这个分类");
  return cat;
}

function sampleN(arr, n) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

// ---- 核心业务逻辑（供 REST API 与 MCP 共用）----
function apiListItems({ owner, category, group, season } = {}) {
  const db = loadDb();
  const out = [];
  for (const raw of db.items) {
    if (raw.archived) continue;
    const it = formatItem(raw);
    if (owner && it.owner !== owner) continue;
    if (category && it.category !== category) continue;
    if (group && it.group !== group) continue;
    if (season && season !== "all") {
      if (!it.seasons.includes(season) && !it.seasons.includes("all")) continue;
    }
    out.push(it);
  }
  out.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return { items: out };
}

function apiGetItem(id) {
  const db = loadDb();
  const raw = db.items.find((x) => x.id === id && !x.archived);
  if (!raw) throw httpErr(404, "物品不存在或已移出");
  const uses = db.history
    .filter((h) => Array.isArray(h.items) && h.items.some((i) => i.id === id))
    .slice(0, 20);
  return {
    ...formatItem(raw),
    notes: raw.notes || [],
    uses,
  };
}

function apiAddItem(body) {
  const name = String(body.name || "").trim();
  if (!name || name.length > 60) throw httpErr(422, "名字必填且不超过 60 字");
  const cat = validateCategory(body.category, body.owner);
  const addedBy = body.added_by || CONFIG.clients.web;
  if (!ROLES[addedBy]) throw httpErr(422, "添加人角色无效");
  const description = String(body.description || "").trim();
  if (cat.text_only) {
    if (!description) throw httpErr(422, "指令必须填写正文");
    if (description.length > 200) throw httpErr(422, "指令正文最多 200 字");
    if (body.image_base64) throw httpErr(422, "指令分类不支持图片");
  } else if (description.length > 500) {
    throw httpErr(422, "备注最多 500 字");
  }
  const imageFile = saveBase64Image(body.image_base64);
  const db = loadDb();
  const item = {
    id: uid(),
    name,
    owner: body.owner,
    category: body.category,
    added_by: addedBy,
    description,
    seasons: normalizeSeasons(body.seasons),
    image_file: imageFile,
    created_at: nowIso(),
    archived: false,
    use_count: 0,
    last_used_at: null,
    notes: [],
  };
  db.items.unshift(item);
  saveDb(db);
  return formatItem(item);
}

function apiBatchAddItems(body) {
  const cat = validateCategory(body.category, body.owner);
  if (cat.text_only) throw httpErr(422, "纯文字指令分类不支持批量传图");
  const addedBy = body.added_by || CONFIG.clients.web;
  if (!ROLES[addedBy]) throw httpErr(422, "添加人角色无效");
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 20) {
    throw httpErr(422, "批量上传每次需 1–20 张图");
  }
  const seasons = normalizeSeasons(body.seasons);
  const db = loadDb();
  let existingCount = db.items.filter((x) => !x.archived && x.owner === body.owner && x.category === body.category).length;
  const created = [];
  for (const entry of body.items) {
    existingCount += 1;
    const autoName = String(entry.name || "").trim() || `${cat.name} #${existingCount}`;
    const imageFile = saveBase64Image(entry.image_base64);
    const item = {
      id: uid(),
      name: autoName.slice(0, 60),
      owner: body.owner,
      category: body.category,
      added_by: addedBy,
      description: String(entry.description || "").trim().slice(0, 500),
      seasons,
      image_file: imageFile,
      created_at: nowIso(),
      archived: false,
      use_count: 0,
      last_used_at: null,
      notes: [],
    };
    db.items.unshift(item);
    created.push(formatItem(item));
  }
  saveDb(db);
  return { count: created.length, items: created };
}

function apiPatchItem(id, body) {
  const db = loadDb();
  const item = db.items.find((x) => x.id === id && !x.archived);
  if (!item) throw httpErr(404, "物品不存在或已移出");
  if (body.remove_image && body.image_base64) throw httpErr(422, "不能同时上传和移除图片");

  const nextOwner = body.owner !== undefined ? body.owner : item.owner;
  const nextCategory = body.category !== undefined ? body.category : item.category;
  const cat = validateCategory(nextCategory, nextOwner);

  const nextName = body.name !== undefined ? String(body.name).trim() : item.name;
  if (!nextName || nextName.length > 60) throw httpErr(422, "名字必填且不超过 60 字");

  const nextDesc = body.description !== undefined ? String(body.description).trim() : item.description;
  const willHaveImg = Boolean(body.image_base64 || (item.image_file && !body.remove_image));
  if (cat.text_only) {
    if (!nextDesc) throw httpErr(422, "指令必须填写正文");
    if (willHaveImg) throw httpErr(422, "指令分类不支持图片");
  }

  // 原地无损换图：保留原卡片 ID 与 notes 数组不变
  if (body.image_base64) {
    item.image_file = saveBase64Image(body.image_base64);
  } else if (body.remove_image) {
    item.image_file = null;
  }
  item.name = nextName;
  item.owner = nextOwner;
  item.category = nextCategory;
  item.description = nextDesc.slice(0, 500);
  if (body.seasons !== undefined) item.seasons = normalizeSeasons(body.seasons);
  if (typeof body.use_count === "number" && body.use_count >= 0) item.use_count = Math.floor(body.use_count);
  if ("last_used_at" in body) item.last_used_at = body.last_used_at || null;

  saveDb(db);
  return formatItem(item);
}

function apiDeleteItem(id) {
  const db = loadDb();
  const item = db.items.find((x) => x.id === id && !x.archived);
  if (!item) throw httpErr(404, "物品不存在或已移出");
  item.archived = true;
  saveDb(db);
  return { removed: id };
}

function apiAddNote(id, body) {
  const author = body.author || CONFIG.clients.web;
  if (!ROLES[author]) throw httpErr(422, "角色不存在");
  const text = String(body.text || "").trim();
  if (!text || text.length > 500) throw httpErr(422, "批注需 1–500 字");
  const db = loadDb();
  const item = db.items.find((x) => x.id === id && !x.archived);
  if (!item) throw httpErr(404, "物品不存在");
  const note = {
    id: uid(),
    item_id: id,
    author,
    author_name: ROLES[author],
    text,
    created_at: nowIso(),
    updated_at: null,
  };
  if (!Array.isArray(item.notes)) item.notes = [];
  item.notes.push(note);
  saveDb(db);
  return note;
}

function apiEditNote(id, noteId, body) {
  const author = body.author || CONFIG.clients.web;
  const text = String(body.text || "").trim();
  if (!text || text.length > 500) throw httpErr(422, "批注需 1–500 字");
  const db = loadDb();
  const item = db.items.find((x) => x.id === id && !x.archived);
  if (!item) throw httpErr(404, "物品不存在");
  const note = (item.notes || []).find((n) => n.id === noteId);
  if (!note) throw httpErr(404, "批注不存在");
  if (note.author !== author) throw httpErr(403, "只能修改自己写的批注");
  note.text = text;
  note.updated_at = nowIso();
  saveDb(db);
  return note;
}

function apiDeleteNote(id, noteId, body) {
  if (!body.confirm) throw httpErr(422, "请先确认删除，传 confirm=true");
  const author = body.author || CONFIG.clients.web;
  const db = loadDb();
  const item = db.items.find((x) => x.id === id && !x.archived);
  if (!item) throw httpErr(404, "物品不存在");
  const idx = (item.notes || []).findIndex((n) => n.id === noteId);
  if (idx < 0) throw httpErr(404, "批注不存在");
  if (item.notes[idx].author !== author) throw httpErr(403, "只能删除自己写的批注");
  item.notes.splice(idx, 1);
  saveDb(db);
  return { removed: noteId };
}

function apiSelect(body, mode) {
  const chosenBy = body.chosen_by || CONFIG.clients.web;
  const target = body.target;
  if (!ROLES[chosenBy] || !ROLES[target]) throw httpErr(422, "角色不存在");
  const line = String(body.line || "").trim().slice(0, 40);
  const db = loadDb();
  let chosen = [];
  const skipped = [];

  if (mode === "pick") {
    const ids = body.item_ids || [];
    if (!Array.isArray(ids) || !ids.length || ids.length > 8) throw httpErr(422, "手挑需 1–8 件物品");
    for (const id of ids) {
      const it = db.items.find((x) => x.id === id && !x.archived && x.owner === target);
      if (!it || !isEnabled(it)) throw httpErr(422, "所选物品必须属于目标角色且有效");
      chosen.push(it);
    }
  } else if (Array.isArray(body.item_ids) && body.item_ids.length) {
    const pool = body.item_ids.map((id) => {
      const it = db.items.find((x) => x.id === id && !x.archived && x.owner === target);
      if (!it || !isEnabled(it)) throw httpErr(422, "候选物品无效");
      return it;
    });
    const cnt = Math.min(8, Math.max(1, Number(body.count || 1)));
    if (cnt > pool.length) throw httpErr(422, "抽取数量不能超过候选数");
    chosen = sampleN(pool, cnt);
  } else {
    let selectedCats = [];
    if (Array.isArray(body.categories) && body.categories.length) {
      selectedCats = body.categories.map((cid) => validateCategory(cid, target));
    } else if (body.mode === "single") {
      selectedCats = [validateCategory(body.category, target)];
    } else {
      selectedCats = CONFIG.categories.filter(
        (c) => c.owners.includes(target) && (c.in_outfit === true || (Array.isArray(c.in_outfit) && c.in_outfit.includes(target)))
      );
    }
    const counts = body.counts || {};
    const mixed = Array.isArray(body.categories) && selectedCats.length > 1;
    for (const cat of selectedCats) {
      const want = mixed ? 1 : Math.min(cat.max_count || 1, Math.max(1, Number(counts[cat.id] || 1)));
      const pool = db.items.filter((x) => !x.archived && x.owner === target && x.category === cat.id);
      if (pool.length) chosen.push(...sampleN(pool, Math.min(want, pool.length)));
      else skipped.push(cat.id);
    }
  }

  if (chosen.length > 8) throw httpErr(422, "单次最多抽取 8 件");
  if (!chosen.length) throw httpErr(409, "对应格子还没有物品，请先放几件进柜子");

  const ts = nowIso();
  for (const it of chosen) {
    it.use_count = (it.use_count || 0) + 1;
    it.last_used_at = ts;
  }
  const snapshots = chosen.map((it) => {
    const cat = CATEGORIES[it.category];
    return { ...formatItem(it), action: cat.action, text_only: Boolean(cat.text_only) };
  });
  let text = `${ROLES[chosenBy]} 为 ${ROLES[target]}${mode === "draw" ? "抽到" : "挑选"}：` +
    snapshots.map((s) => `${s.action}${s.name}${s.text_only ? `（${s.description}）` : ""}`).join("；");
  if (line) text += "。" + line;
  const record = {
    id: uid(),
    mode,
    chosen_by: chosenBy,
    chosen_by_name: ROLES[chosenBy],
    target,
    target_name: ROLES[target],
    items: snapshots,
    line,
    text,
    wardrobe_url: PUBLIC_URL + "/",
    created_at: ts,
    skipped_categories: skipped,
  };
  db.history.unshift(record);
  saveDb(db);
  return record;
}

// ---- MCP 工具定义与处理（Streamable HTTP JSON-RPC）----
const MCP_TOOLS = [
  {
    name: "wardrobe_config",
    description: "读取双人衣橱的角色、四大主格、15个细分分类和抽一套规则。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "wardrobe_link",
    description: "取得打开双人衣橱的网页入口（不含任何密钥）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "wardrobe_list",
    description: "查看衣橱物品列表，可按 owner(human/ai)、group(outfit/footwear/accessories/secret)、category 或 season(spring/summer/autumn/winter/all) 筛选。",
    inputSchema: {
      type: "object",
      properties: {
        owner: { type: "string" },
        group: { type: "string" },
        category: { type: "string" },
        season: { type: "string" },
      },
    },
  },
  {
    name: "wardrobe_view",
    description: "读取单品详情、季节标签、双方批注与使用次数；若有照片，同时返回标准 MCP Base64 图像块供 AI 肉眼直看原图。",
    inputSchema: {
      type: "object",
      properties: { item_id: { type: "string" } },
      required: ["item_id"],
    },
  },
  {
    name: "wardrobe_add",
    description: "往衣橱添加单品，可附季节标签与备注。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        owner: { type: "string" },
        category: { type: "string" },
        description: { type: "string" },
        seasons: { type: "array", items: { type: "string" } },
      },
      required: ["name", "owner", "category"],
    },
  },
  {
    name: "wardrobe_edit",
    description: "修改单品名称、归属、分类、季节或备注（保留原ID与全部批注）。",
    inputSchema: {
      type: "object",
      properties: {
        item_id: { type: "string" },
        name: { type: "string" },
        owner: { type: "string" },
        category: { type: "string" },
        description: { type: "string" },
        seasons: { type: "array", items: { type: "string" } },
      },
      required: ["item_id"],
    },
  },
  {
    name: "wardrobe_remove",
    description: "从衣橱移出物品（保留历史穿搭记录）。",
    inputSchema: { type: "object", properties: { item_id: { type: "string" } }, required: ["item_id"] },
  },
  {
    name: "wardrobe_note",
    description: "在单品卡片背面写一条批注。",
    inputSchema: {
      type: "object",
      properties: { item_id: { type: "string" }, text: { type: "string" } },
      required: ["item_id", "text"],
    },
  },
  {
    name: "wardrobe_note_edit",
    description: "修改自己写的批注。",
    inputSchema: {
      type: "object",
      properties: { item_id: { type: "string" }, note_id: { type: "string" }, text: { type: "string" } },
      required: ["item_id", "note_id", "text"],
    },
  },
  {
    name: "wardrobe_note_delete",
    description: "删除自己写的批注（需 confirm=true）。",
    inputSchema: {
      type: "object",
      properties: { item_id: { type: "string" }, note_id: { type: "string" }, confirm: { type: "boolean" } },
      required: ["item_id", "note_id", "confirm"],
    },
  },
  {
    name: "wardrobe_draw",
    description: "为对方抽一套或按指定分类/候选池随机抽取穿搭。",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string" },
        mode: { type: "string", enum: ["outfit", "single"] },
        category: { type: "string" },
        categories: { type: "array", items: { type: "string" } },
        item_ids: { type: "array", items: { type: "string" } },
        count: { type: "integer" },
        line: { type: "string" },
      },
      required: ["target"],
    },
  },
  {
    name: "wardrobe_pick",
    description: "为目标手挑 1–8 件单品并附一句话。",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string" },
        item_ids: { type: "array", items: { type: "string" } },
        line: { type: "string" },
      },
      required: ["target", "item_ids"],
    },
  },
  {
    name: "wardrobe_history",
    description: "查看最近穿搭抽挑历史记录。",
    inputSchema: {
      type: "object",
      properties: { target: { type: "string" }, limit: { type: "integer" }, offset: { type: "integer" } },
    },
  },
  {
    name: "wardrobe_unread",
    description: "查看人类发起的未读抽挑记录。",
    inputSchema: { type: "object", properties: { limit: { type: "integer" } } },
  },
  {
    name: "wardrobe_mark_read",
    description: "将已读抽挑记录 ID 标记为已读。",
    inputSchema: {
      type: "object",
      properties: { record_ids: { type: "array", items: { type: "string" } } },
      required: ["record_ids"],
    },
  },
];

const MIME_BY_EXT = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

function callMcpTool(name, args = {}) {
  const aiRole = CONFIG.clients.mcp;
  switch (name) {
    case "wardrobe_config":
      return [{ type: "text", text: JSON.stringify(CONFIG, null, 2) }];
    case "wardrobe_link":
      return [{ type: "text", text: JSON.stringify({ label: "打开衣橱", url: PUBLIC_URL + "/" }) }];
    case "wardrobe_list":
      return [{ type: "text", text: JSON.stringify(apiListItems(args), null, 2) }];
    case "wardrobe_view": {
      const item = apiGetItem(args.item_id);
      const blocks = [{ type: "text", text: JSON.stringify(item, null, 2) }];
      if (item.image_file) {
        const imgPath = path.join(UPLOADS_DIR, item.image_file);
        if (fs.existsSync(imgPath)) {
          const ext = path.extname(item.image_file).toLowerCase();
          blocks.push({
            type: "image",
            data: fs.readFileSync(imgPath).toString("base64"),
            mimeType: MIME_BY_EXT[ext] || "image/jpeg",
          });
        }
      }
      return blocks;
    }
    case "wardrobe_add":
      return [{ type: "text", text: JSON.stringify(apiAddItem({ ...args, added_by: aiRole }), null, 2) }];
    case "wardrobe_edit":
      return [{ type: "text", text: JSON.stringify(apiPatchItem(args.item_id, args), null, 2) }];
    case "wardrobe_remove":
      return [{ type: "text", text: JSON.stringify(apiDeleteItem(args.item_id), null, 2) }];
    case "wardrobe_note":
      return [{ type: "text", text: JSON.stringify(apiAddNote(args.item_id, { author: aiRole, text: args.text }), null, 2) }];
    case "wardrobe_note_edit":
      return [{ type: "text", text: JSON.stringify(apiEditNote(args.item_id, args.note_id, { author: aiRole, text: args.text }), null, 2) }];
    case "wardrobe_note_delete":
      return [{ type: "text", text: JSON.stringify(apiDeleteNote(args.item_id, args.note_id, { author: aiRole, confirm: args.confirm }), null, 2) }];
    case "wardrobe_draw":
      return [{ type: "text", text: JSON.stringify(apiSelect({ ...args, chosen_by: aiRole }, "draw"), null, 2) }];
    case "wardrobe_pick":
      return [{ type: "text", text: JSON.stringify(apiSelect({ ...args, chosen_by: aiRole }, "pick"), null, 2) }];
    case "wardrobe_history": {
      const db = loadDb();
      const rows = db.history.filter((h) => !args.target || h.target === args.target);
      const off = Math.max(0, Number(args.offset || 0));
      const lim = Math.min(100, Math.max(1, Number(args.limit || 20)));
      return [{ type: "text", text: JSON.stringify({ history: rows.slice(off, off + lim) }, null, 2) }];
    }
    case "wardrobe_unread": {
      const db = loadDb();
      const unread = db.history.filter((h) => h.chosen_by === CONFIG.clients.web && !db.readReceipts[h.id]);
      const lim = Math.min(100, Math.max(1, Number(args.limit || 20)));
      return [{ type: "text", text: JSON.stringify({ history: unread.slice(0, lim), remaining: Math.max(0, unread.length - lim) }, null, 2) }];
    }
    case "wardrobe_mark_read": {
      const db = loadDb();
      const ts = nowIso();
      for (const rid of args.record_ids || []) db.readReceipts[rid] = ts;
      saveDb(db);
      return [{ type: "text", text: JSON.stringify({ read: args.record_ids || [], read_at: ts }) }];
    }
    default:
      throw httpErr(400, "未知工具: " + name);
  }
}

// ---- HTTP 服务 ----
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 60 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        req.destroy();
        reject(httpErr(413, "请求体过大"));
      } else {
        chunks.push(c);
      }
    });
    req.on("end", () => {
      if (!total) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(httpErr(400, "JSON 格式错误"));
      }
    });
    req.on("error", reject);
  });
}

function checkBearer(req) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return false;
  return safeEqual(auth.slice(7).trim(), API_KEY);
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = urlObj.pathname;

    if (pathname === "/health") {
      return sendJson(res, 200, { status: "ok", version: VERSION, title: CONFIG.title });
    }

    // 动态 PWA Manifest（自动适配根路径或子路径，彻底解决 iOS 添加到主屏幕报错）
    if (pathname === "/manifest.webmanifest" || pathname === "/manifest.json" || pathname === "/static/manifest.webmanifest") {
      const prefix = getPublicBasePath();
      const base = prefix ? prefix + "/" : "/";
      const manifest = {
        id: base,
        name: CONFIG.title,
        short_name: CONFIG.title.slice(0, 6),
        lang: "zh-CN",
        start_url: base,
        scope: base,
        display: "standalone",
        background_color: "#F7FAFC",
        theme_color: "#F7FAFC",
        icons: [
          { src: `${prefix}/static/icon.svg`, sizes: "any", type: "image/svg+xml", purpose: "any maskable" },
        ],
      };
      const body = JSON.stringify(manifest, null, 2);
      res.writeHead(200, { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-cache" });
      return res.end(body);
    }

    // ---- Streamable HTTP MCP 入口: /mcp/<MCP_KEY> 或 /mcp (Bearer) ----
    const mcpMatch = /^\/mcp(?:\/([A-Za-z0-9_-]+))?\/?$/.exec(pathname);
    if (mcpMatch) {
      const pathKey = mcpMatch[1] || "";
      const hdrKey = (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
      if (!MCP_KEY || (!safeEqual(pathKey, MCP_KEY) && !safeEqual(hdrKey, MCP_KEY))) {
        return sendJson(res, 404, { detail: "MCP 地址无效" });
      }
      if (req.method === "GET") {
        res.writeHead(405, { Allow: "POST", "Content-Type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ detail: "请使用 POST 调用 MCP" }));
      }
      if (req.method !== "POST") return sendJson(res, 405, { detail: "Method not allowed" });

      const msg = await readJsonBody(req, 4 * 1024 * 1024);
      const id = msg.id ?? null;
      if (msg.method === "notifications/initialized" || id === null) {
        res.writeHead(202);
        return res.end();
      }
      if (msg.method === "initialize") {
        return sendJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: msg.params?.protocolVersion || "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "couple-wardrobe-mcp", version: VERSION },
          },
        });
      }
      if (msg.method === "ping") return sendJson(res, 200, { jsonrpc: "2.0", id, result: {} });
      if (msg.method === "tools/list") return sendJson(res, 200, { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } });
      if (msg.method === "tools/call") {
        try {
          const content = callMcpTool(msg.params?.name, msg.params?.arguments || {});
          return sendJson(res, 200, { jsonrpc: "2.0", id, result: { content } });
        } catch (err) {
          return sendJson(res, 200, {
            jsonrpc: "2.0",
            id,
            result: { isError: true, content: [{ type: "text", text: err.message }] },
          });
        }
      }
      return sendJson(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    }

    // ---- 受保护 REST API (/api/*) ----
    if (pathname.startsWith("/api/")) {
      if (!checkBearer(req)) return sendJson(res, 401, { detail: "访问密钥无效，请重新输入" });

      if (pathname === "/api/config" && req.method === "GET") return sendJson(res, 200, CONFIG);
      if (pathname === "/api/link" && req.method === "GET") return sendJson(res, 200, { label: "打开衣橱", url: PUBLIC_URL + "/" });

      const mediaM = /^\/api\/media\/([a-f0-9]{32}\.(?:jpg|png|webp|gif))$/.exec(pathname);
      if (mediaM && req.method === "GET") {
        const fpath = path.join(UPLOADS_DIR, mediaM[1]);
        if (!fs.existsSync(fpath)) return sendJson(res, 404, { detail: "图片不存在" });
        const ext = path.extname(fpath).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME_BY_EXT[ext] || "application/octet-stream", "Cache-Control": "private, max-age=3600" });
        return fs.createReadStream(fpath).pipe(res);
      }

      if (pathname === "/api/items" && req.method === "GET") {
        return sendJson(res, 200, apiListItems({
          owner: urlObj.searchParams.get("owner") || undefined,
          category: urlObj.searchParams.get("category") || undefined,
          group: urlObj.searchParams.get("group") || undefined,
          season: urlObj.searchParams.get("season") || undefined,
        }));
      }
      if (pathname === "/api/items" && req.method === "POST") {
        return sendJson(res, 201, apiAddItem(await readJsonBody(req)));
      }
      if (pathname === "/api/items/batch" && req.method === "POST") {
        return sendJson(res, 201, apiBatchAddItems(await readJsonBody(req)));
      }

      const itemM = /^\/api\/items\/([a-f0-9]{32})$/.exec(pathname);
      if (itemM) {
        if (req.method === "GET") return sendJson(res, 200, apiGetItem(itemM[1]));
        if (req.method === "PATCH") return sendJson(res, 200, apiPatchItem(itemM[1], await readJsonBody(req)));
        if (req.method === "DELETE") return sendJson(res, 200, apiDeleteItem(itemM[1]));
      }

      const notesM = /^\/api\/items\/([a-f0-9]{32})\/notes$/.exec(pathname);
      if (notesM && req.method === "POST") {
        return sendJson(res, 201, apiAddNote(notesM[1], await readJsonBody(req)));
      }

      const noteM = /^\/api\/items\/([a-f0-9]{32})\/notes\/([a-f0-9]{32})$/.exec(pathname);
      if (noteM) {
        if (req.method === "PATCH") return sendJson(res, 200, apiEditNote(noteM[1], noteM[2], await readJsonBody(req)));
        if (req.method === "DELETE") return sendJson(res, 200, apiDeleteNote(noteM[1], noteM[2], await readJsonBody(req)));
      }

      if (pathname === "/api/draw" && req.method === "POST") return sendJson(res, 201, apiSelect(await readJsonBody(req), "draw"));
      if (pathname === "/api/pick" && req.method === "POST") return sendJson(res, 201, apiSelect(await readJsonBody(req), "pick"));

      if (pathname === "/api/history" && req.method === "GET") {
        const db = loadDb();
        const target = urlObj.searchParams.get("target");
        const limit = Math.min(100, Math.max(1, Number(urlObj.searchParams.get("limit") || 20)));
        const offset = Math.max(0, Number(urlObj.searchParams.get("offset") || 0));
        const rows = db.history.filter((h) => !target || h.target === target);
        return sendJson(res, 200, { history: rows.slice(offset, offset + limit) });
      }
      return sendJson(res, 404, { detail: "API 不存在" });
    }

    // ---- 静态前端文件 ----
    if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { detail: "Method not allowed" });
    let rel = pathname === "/" ? "index.html" : pathname.replace(/^\/static\//, "").replace(/^\/+/, "");
    const fpath = path.resolve(PUBLIC_DIR, rel);
    if (!fpath.startsWith(PUBLIC_DIR) || !fs.existsSync(fpath) || !fs.statSync(fpath).isFile()) {
      return sendJson(res, 404, { detail: "Not found" });
    }
    const ext = path.extname(fpath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_BY_EXT[ext] || "application/octet-stream",
      "Cache-Control": rel === "index.html" ? "no-cache" : "public, max-age=3600",
    });
    fs.createReadStream(fpath).pipe(res);
  } catch (err) {
    sendJson(res, err.status || 500, { detail: err.message || "服务器内部错误" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[couple-wardrobe-mcp] v${VERSION} running at http://${HOST}:${PORT}`);
  console.log(`  Web UI : ${PUBLIC_URL}/`);
  console.log(`  Data   : ${DATA_DIR}`);
  console.log(`  MCP    : ${MCP_KEY ? "ENABLED (/mcp/<WARDROBE_MCP_KEY>)" : "DISABLED (set WARDROBE_MCP_KEY in .env)"}`);
});
