
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c;
  }
  return table;
})();

function crc32(str) {
  const bytes = new TextEncoder().encode(str);
  let crc = 0 ^ -1;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 255];
  }
  return (crc ^ -1) >>> 0;
}

// Sửa theo cơ chế ký URL của 123Pan
function signedUrl(rawUrl) {
  const u = new URL(rawUrl);

  const table = [
    "a","d","e","f","g","h","l","m","y","i",
    "j","n","o","p","k","q","r","s","t","u",
    "b","c","v","w","s","z"
  ];

  const now = new Date();
  const pad = n => String(n).padStart(2, "0");

  const timestamp = String(Math.floor(now.getTime() / 1000));

  const date =
    `${now.getFullYear()}${pad(now.getMonth()+1)}` +
    `${pad(now.getDate())}${pad(now.getHours())}` +
    `${pad(now.getMinutes())}`;

  const timeSign = String(crc32(
    [...date].map(x => table[Number(x)] || "a").join("")
  ));

  const random = String(Math.round(1e7 * Math.random()));

  const dataSign = String(crc32(
    [timestamp, random, u.pathname, "web", "3", timeSign].join("|")
  ));

  // Quan trọng: timeSign là TÊN tham số
  u.searchParams.set(
    timeSign,
    `${timestamp}-${random}-${dataSign}`
  );

  return u.toString();
}

async function api(path, params = {}, method = "GET", body = null) {
  const u = new URL("https://yun.123pan.com/b/api" + path);

  Object.entries(params).forEach(([k, v]) => {
    u.searchParams.set(k, String(v));
  });

  const headers = {
    "Origin": "https://yun.123pan.com",
    "Referer": "https://yun.123pan.com/",
    "User-Agent": "Mozilla/5.0",
    "Platform": "web",
    "App-Version": "3"
  };

  if (body) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(signedUrl(u.toString()), {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });

  if (!res.ok) {
    throw new Error("123Pan HTTP " + res.status);
  }

  const json = await res.json();

  if (
    json.code !== 0 &&
    json.code !== 200 &&
    json.code !== "0" &&
    json.code !== "200"
  ) {
    throw new Error(json.message || "123Pan API error " + json.code);
  }

  return json;
}

gopeed.events.onResolve(async ctx => {
  const original = new URL(ctx.req.url);
  const path = decodeURIComponent(original.pathname);

  const match =
    path.match(/\/123pan\/([A-Za-z0-9_-]+)/) ||
    path.match(/\/s\/([A-Za-z0-9_-]+)/);

  if (!match) {
    throw new Error("Không nhận dạng được mã chia sẻ 123Pan");
  }

  const shareKey = match[1];

  const password =
    original.searchParams.get("pwd") ||
    original.searchParams.get("password") ||
    "";

  const files = [];
  const visited = new Set();

  async function getFolder(parentId) {
    if (visited.has(String(parentId))) return;
    visited.add(String(parentId));

    let page = 1;

    while (true) {
      const result = await api("/share/get", {
        limit: 100,
        next: 0,
        orderBy: "file_id",
        orderDirection: "desc",
        parentFileId: parentId,
        Page: page,
        shareKey,
        SharePwd: password
      });

      const list = result.data?.InfoList || [];

      for (const f of list) {
        if (Number(f.Type) === 1) {
          await getFolder(String(f.FileId));
          continue;
        }

        const info = await api(
          "/share/download/info",
          {},
          "POST",
          {
            shareKey,
            SharePwd: password,
            etag: f.Etag || "",
            fileId: f.FileId,
            s3keyFlag: f.S3KeyFlag || "",
            size: f.Size
          }
        );

        let downloadUrl = info.data?.DownloadURL;

        if (!downloadUrl) {
          throw new Error(
            "Không lấy được link tải: " + f.FileName
          );
        }

        try {
          const d = new URL(downloadUrl);
          const p = d.searchParams.get("params");
          if (p) downloadUrl = atob(p);
        } catch (_) {}

        files.push({
          name: f.FileName,
          size: Number(f.Size || 0),
          req: {
            url: downloadUrl,
            headers: {
              "User-Agent": "Mozilla/5.0"
            }
          }
        });
      }

      if (
        list.length === 0 ||
        result.data?.Next === "-1" ||
        result.data?.Next === -1
      ) {
        break;
      }

      page++;
    }
  }

  await getFolder("0");

  if (!files.length) {
    throw new Error(
      "Không tìm thấy tệp trong thư mục chia sẻ 123Pan"
    );
  }

  ctx.res = {
    name: "123Pan",
    files
  };
});
