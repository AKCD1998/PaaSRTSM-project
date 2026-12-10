import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

const prefix = "/boss-appointments/owner/";
const files = {
  "": ["index.html", "text/html"],
  "owner.js": ["owner.js", "text/javascript"],
  "owner.css": ["owner.css", "text/css"],
  "setup.html": ["setup.html", "text/html"],
  "setup.js": ["setup.js", "text/javascript"],
};

createServer(async (req, res) => {
  const pathname = new URL(req.url, "http://127.0.0.1").pathname;
  const asset = pathname.startsWith(prefix) && Object.hasOwn(files, pathname.slice(prefix.length)) ?
    files[pathname.slice(prefix.length)] : null;
  if (!asset) return res.writeHead(404).end();
  const [file, type] = asset;
  const content = await readFile(new URL(`../owner-web/${file}`, import.meta.url));
  return res.writeHead(200, { "Content-Type": `${type}; charset=utf-8` }).end(content);
}).listen(4174, "127.0.0.1");
