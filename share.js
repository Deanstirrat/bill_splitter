// Stores read-only bill snapshots behind short links.
const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");

const ID_PATTERN = /^[A-Za-z0-9_-]{12}$/;
const MAX_PEOPLE = 50;
const MAX_ITEMS = 500;
const MAX_PER_HOUR = 30;

// On Railway the container disk is wiped on every deploy, so only a volume
// (or an explicit DATA_DIR) is safe. Better to refuse than to hand out links that die.
const dataDir = (env = process.env) =>
  env.DATA_DIR ||
  env.RAILWAY_VOLUME_MOUNT_PATH ||
  (env.RAILWAY_ENVIRONMENT ? null : path.join(__dirname, "data"));

const text = (value, max = 100) => (typeof value === "string" ? value.slice(0, max) : "");
const oneOf = (value, options) => (options.includes(value) ? value : options[0]);

// Keep only the fields the share page needs; returns null if the bill is unusable.
const sanitizeBill = (input) => {
  const { bill, people, unassigned } = input ?? {};
  if (!bill || !Array.isArray(people) || !Array.isArray(unassigned)) return null;
  if (!people.length || people.length > MAX_PEOPLE) return null;

  const allItems = [...unassigned, ...people.flatMap((p) => (Array.isArray(p?.items) ? p.items : []))];
  if (!allItems.length || allItems.length > MAX_ITEMS) return null;

  const item = (raw) => {
    const clean = { name: text(raw?.name), price: text(raw?.price, 20) };
    const { of, ways } = raw?.share ?? {};
    if (Number.isSafeInteger(of) && Number.isSafeInteger(ways) && ways > 1) clean.share = { of, ways };
    return clean;
  };

  return {
    bill: {
      name: text(bill.name),
      tax: text(bill.tax, 20),
      taxMode: oneOf(bill.taxMode, ["amount", "percent"]),
      tip: text(bill.tip, 20),
      tipMode: oneOf(bill.tipMode, ["amount", "percent"]),
      fee: text(bill.fee, 20),
      feeAllocation: oneOf(bill.feeAllocation, ["even", "proportional"]),
      actualTotal: text(bill.actualTotal, 20),
    },
    people: people.map((p, i) => ({
      id: `p${i}`,
      name: text(p?.name),
      items: (Array.isArray(p?.items) ? p.items : []).map(item),
    })),
    unassigned: unassigned.map(item),
  };
};

const registerShareRoutes = (app, publicDir) => {
  const recent = new Map();
  const rateLimited = (ip) => {
    const cutoff = Date.now() - 60 * 60 * 1000;
    const hits = (recent.get(ip) ?? []).filter((t) => t > cutoff);
    if (hits.length >= MAX_PER_HOUR) return true;
    recent.set(ip, [...hits, Date.now()]);
    return false;
  };

  app.post("/api/share", async (req, res) => {
    const root = dataDir();
    if (!root) {
      return res.status(503).json({ error: "Sharing isn't set up yet: the server needs a storage volume." });
    }
    const snapshot = sanitizeBill(req.body);
    if (!snapshot) {
      return res.status(400).json({ error: "Add at least one person and one item before sharing." });
    }
    if (rateLimited(req.ip)) {
      return res.status(429).json({ error: "Too many links created. Try again later." });
    }
    try {
      const dir = path.join(root, "shares");
      await fs.mkdir(dir, { recursive: true });
      const id = crypto.randomBytes(9).toString("base64url");
      const record = { createdAt: new Date().toISOString(), ...snapshot };
      await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify(record), { flag: "wx" });
      res.status(201).json({ id, path: `/s/${id}` });
    } catch (err) {
      console.error("Create share error:", err);
      res.status(500).json({ error: "Couldn't save the share link." });
    }
  });

  app.get("/api/share/:id", async (req, res) => {
    const root = dataDir();
    if (!root || !ID_PATTERN.test(req.params.id)) return res.status(404).json({ error: "Not found" });
    try {
      const raw = await fs.readFile(path.join(root, "shares", `${req.params.id}.json`), "utf8");
      res.set("X-Robots-Tag", "noindex").type("application/json").send(raw);
    } catch (err) {
      if (err.code !== "ENOENT") console.error("Read share error:", err);
      res.status(404).json({ error: "Not found" });
    }
  });

  app.get("/s/:id", (req, res) => {
    res.set("X-Robots-Tag", "noindex").sendFile(path.join(publicDir, "share.html"));
  });
};

module.exports = { registerShareRoutes, sanitizeBill, dataDir };
