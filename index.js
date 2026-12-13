
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++)
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc32(s) {
  const b = new TextEncoder().encode(s);
  let c = -1;
  for (const x of b)
    c = (c >>> 8) ^ CRC_TABLE[(c ^ x) & 255];
  return (c ^ -1) >>> 0;
}

function signedUrl(raw) {
  const u = new URL(raw);
  const table = ["a","d","e","f","g","h","l","m","y","i","j","n","o","p","k","q","r","s","t","u","b","c","v","w","s","z"];
  const n = new Date();
  const pad = x => String(x).padStart(2, "0");
  const date = `${n.getFullYear()}${pad(n.getMonth()+1)}${pad(n.getDate())}${pad(n.getHours())}${pad(n.getMinutes())}`;
  const timeSign = String(crc32([...date].map(x => table[Number(x)] || "a").join("")));
  const stamp = String(Math.floor(n.getTime()/1000));
  const random = String(Math.round(1e7*Math.random()));
  const dataSign = String(crc32([stamp,random,u.pathname,"web","3",timeSign].join("|")));
  u.searchParams.set(timeSign, `${stamp}-${random}-${dataSign}`);
  return u.toString();
}

gopeed.events.onResolve(async ctx => {
  let resultName = "API_UNKNOWN";
  try {
    const original = new URL(ctx.req.url);
    const match = decodeURIComponent(original.pathname).match(/\/123pan\/([A-Za-z0-9_-]+)/)
      || original.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);

    if (!match) throw new Error("SHARE_KEY_NOT_FOUND");

    const shareKey = match[1];
    const password = original.searchParams.get("pwd")
      || original.searchParams.get("password") || "";

    const apiUrl = new URL("https://yun.123pan.com/b/api/share/get");
    const params = {
      limit: "100",
      next: "0",
      orderBy: "file_id",
      orderDirection: "desc",
      parentFileId: "0",
      Page: "1",
      shareKey,
      SharePwd: password
    };

    for (const [k,v] of Object.entries(params))
      apiUrl.searchParams.set(k,v);

    const response = await fetch(signedUrl(apiUrl.toString()), {
      headers: {
        Origin: "https://yun.123pan.com",
        Referer: "https://yun.123pan.com/",
        "User-Agent": "Mozilla/5.0",
        Platform: "web",
        "App-Version": "3"
      }
    });

    if (!response.ok)
      throw new Error("HTTP_" + response.status);

    const json = await response.json();
    if (json.code !== 0 && json.code !== 200)
      throw new Error("API_" + json.code + "_" + (json.message || "NO_MESSAGE"));

    const list = json.data?.InfoList || [];
    if (!list.length) throw new Error("API_OK_BUT_EMPTY_FILE_LIST");

    resultName = "API_OK_" + list.length + "_FILES";
    ctx.res = {
      name: "123Pan Diagnostic",
      files: list.map(f => ({
        name: "FOUND_" + String(f.FileName || "unnamed").replace(/[\\/:*?"<>|]/g, "_"),
        size: Number(f.Size || 0),
        req: { url: "https://example.com/" }
      }))
    };
    return;
  } catch (e) {
    resultName = "API_ERROR_" + String(e.message || e)
      .replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100);
  }

  ctx.res = {
    name: "123Pan Diagnostic",
    files: [{
      name: resultName + ".txt",
      size: 1,
      req: { url: "https://example.com/" }
    }]
  };
});
