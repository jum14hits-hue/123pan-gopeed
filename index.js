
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

async function apiRequest(path, params, body) {
  const u = new URL("https://yun.123pan.com/b/api/" + path);

  if (params) {
    for (const [k,v] of Object.entries(params))
      u.searchParams.set(k, String(v));
  }

  const headers = {
    Origin: "https://yun.123pan.com",
    Referer: "https://yun.123pan.com/",
    "User-Agent": "Mozilla/5.0",
    Platform: "web",
    "App-Version": "3"
  };

  if (body) headers["Content-Type"] = "application/json";

  const res = await fetch(signedUrl(u.toString()), {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined
  });

  if (!res.ok) throw new Error("HTTP_" + res.status);

  const json = await res.json();

  if (json.code !== 0 && json.code !== 200)
    throw new Error("API_" + json.code + "_" + (json.message || "ERROR"));

  return json;
}

async function getFolderFiles(shareKey, password, parentId, path, depth = 0) {
  if (depth > 15) throw new Error("FOLDER_DEPTH_LIMIT");

  const results = [];
  let page = 1;

  while (page <= 100) {
    const json = await apiRequest("share/get", {
      limit: 100,
      next: 0,
      orderBy: "file_id",
      orderDirection: "desc",
      parentFileId: parentId,
      Page: page,
      shareKey,
      SharePwd: password
    });

    const list = json.data?.InfoList || [];

    for (const f of list) {
      const currentPath = path
        ? path + "/" + f.FileName
        : f.FileName;

      if (Number(f.Type) === 1) {
        const children = await getFolderFiles(
          shareKey,
          password,
          f.FileId,
          currentPath,
          depth + 1
        );
        results.push(...children);
      } else {
        results.push({
          file: f,
          path: currentPath
        });
      }
    }

    if (
      list.length === 0 ||
      json.data?.Next === "-1" ||
      json.data?.Next === -1
    ) break;

    page++;
  }

  return results;
}

async function getDownloadUrl(shareKey, password, file) {
  const json = await apiRequest("share/download/info", null, {
    shareKey,
    SharePwd: password,
    etag: file.Etag || "",
    fileId: file.FileId,
    s3keyFlag: file.S3KeyFlag || "",
    size: file.Size
  });

  let url = json.data?.DownloadURL || "";

  if (!url) throw new Error("DOWNLOAD_URL_EMPTY");

  try {
    const u = new URL(url);
    const encoded = u.searchParams.get("params");
    if (encoded) url = atob(encoded);
  } catch (_) {}

  return url;
}

gopeed.events.onResolve(async ctx => {
  try {
    const original = new URL(ctx.req.url);

    const match =
      decodeURIComponent(original.pathname).match(/\/123pan\/([A-Za-z0-9_-]+)/) ||
      original.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);

    if (!match) throw new Error("SHARE_KEY_NOT_FOUND");

    const shareKey = match[1];
    const password =
      original.searchParams.get("pwd") ||
      original.searchParams.get("password") || "";

    const allFiles = await getFolderFiles(
      shareKey,
      password,
      "0",
      ""
    );

    if (!allFiles.length)
      throw new Error("FOLDER_CONTAINS_NO_FILES");

    const files = [];

    for (const item of allFiles) {
      const url = await getDownloadUrl(
        shareKey,
        password,
        item.file
      );

      files.push({
        name: item.path,
        size: Number(item.file.Size || 0),
        req: {
          url,
          headers: {
            Referer: "https://yun.123pan.com/"
          }
        }
      });
    }

    ctx.res = {
      name: "123Pan",
      files
    };

  } catch (e) {
    const msg = String(e.message || e)
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 100);

    ctx.res = {
      name: "123Pan Diagnostic",
      files: [{
        name: "API_ERROR_" + msg + ".txt",
        size: 1,
        req: {
          url: "https://example.com/"
        }
      }]
    };
  }
});
