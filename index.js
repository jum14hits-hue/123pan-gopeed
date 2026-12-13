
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

function crc32(value) {
  const bytes = new TextEncoder().encode(value);
  let crc = -1;

  for (const byte of bytes) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 255];
  }

  return (crc ^ -1) >>> 0;
}

function signedUrl(raw) {
  const url = new URL(raw);
  const map = "adefghlmyijnopkqrstubcvwsz";
  const now = new Date();
  const pad = n => String(n).padStart(2, "0");

  const date =
    now.getFullYear() +
    pad(now.getMonth() + 1) +
    pad(now.getDate()) +
    pad(now.getHours()) +
    pad(now.getMinutes());

  const mapped = [...date]
    .map(ch => {
      const n = Number(ch);
      return map[n === 0 ? 0 : n - 1];
    })
    .join("");

  const timeSign = String(crc32(mapped));
  const stamp = String(Math.floor(now.getTime() / 1000));
  const random = String(Math.round(1e7 * Math.random()));

  const dataSign = String(
    crc32(`${stamp}|${random}|${url.pathname}|web|3|${timeSign}`)
  );

  url.searchParams.set(timeSign, `${stamp}-${random}-${dataSign}`);
  return url.toString();
}

function androidSignedUrl(path) {
  const map = "adefghlmyijnopkqrstubcvwsz";
  const seconds = Math.floor(Date.now() / 1000);
  const dateObject = new Date((seconds + 8 * 3600) * 1000);
  const pad = n => String(n).padStart(2, "0");

  const date =
    dateObject.getUTCFullYear() +
    pad(dateObject.getUTCMonth() + 1) +
    pad(dateObject.getUTCDate()) +
    pad(dateObject.getUTCHours()) +
    pad(dateObject.getUTCMinutes());

  const mapped = [...date]
    .map(ch => {
      const n = Number(ch);
      return map[n === 0 ? 0 : n - 1];
    })
    .join("");

  const y = String(crc32(mapped));
  const randomInt = Math.floor(Math.random() * 10000000) + 1;
  const random = String(Math.floor((10000000 * randomInt) / 10000));

  const sign = String(
    crc32(`${seconds}|${random}|${path}|android|61|${y}`)
  );

  return `https://www.123pan.cn${path}?${y}=${seconds}-${random}-${sign}`;
}

async function apiRequest(path, params, body) {
  const url = new URL("https://yun.123pan.com/b/api/" + path);

  if (params) {
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, String(value));
    }
  }

  const headers = {
    Origin: "https://yun.123pan.com",
    Referer: "https://yun.123pan.com/",
    "User-Agent": "Mozilla/5.0",
    Platform: "web",
    "App-Version": "3"
  };

  if (body) headers["Content-Type"] = "application/json";

  const response = await fetch(signedUrl(url.toString()), {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined
  });

  if (!response.ok) throw new Error("HTTP_" + response.status);

  const json = await response.json();

  if (json.code !== 0 && json.code !== 200) {
    throw new Error("API_" + json.code + "_" + (json.message || "ERROR"));
  }

  return json;
}

async function getFolderFiles(
  shareKey,
  password,
  parentId,
  folderPath,
  depth = 0
) {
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

    for (const file of list) {
      const currentPath = folderPath
        ? folderPath + "/" + file.FileName
        : file.FileName;

      if (Number(file.Type) === 1) {
        const children = await getFolderFiles(
          shareKey,
          password,
          file.FileId,
          currentPath,
          depth + 1
        );

        results.push(...children);
      } else {
        results.push({ file, path: currentPath });
      }
    }

    if (
      list.length === 0 ||
      json.data?.Next === "-1" ||
      json.data?.Next === -1
    ) {
      break;
    }

    page++;
  }

  return results;
}

async function getDownloadUrl(shareKey, password, file) {
  const paths = [
    "/b/api/v2/share/download/info",
    "/b/api/share/download/info"
  ];

  let lastError = "DOWNLOAD_FAILED";

  for (const path of paths) {
    try {
      const headers = {
        "User-Agent": "123pan/v2.4.0(Android_7.1.2;Xiaomi)",
        "Content-Type": "application/json",
        Platform: "android",
        "App-Version": "61",
        "X-App-Version": "2.4.0",
        OSVersion: "Android_7.1.2",
        DeviceType: "M2101K9C",
        DeviceName: "Xiaomi",
        "X-Channel": "1004",
        LoginUUID: "123pan-gopeed-client"
      };

      const body = {
        ShareKey: shareKey,
        FileID: Number(file.FileId),
        S3keyFlag: file.S3KeyFlag || "",
        Size: Number(file.Size || 0),
        Etag: file.Etag || ""
      };

      const response = await fetch(androidSignedUrl(path), {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      });

      if (!response.ok) {
        lastError = "ANDROID_HTTP_" + response.status;
        continue;
      }

      const json = await response.json();

      if (json.code !== 0 && json.code !== 200) {
        lastError = "ANDROID_API_" + json.code;
        continue;
      }

      const data = json.data || {};

      let url =
        data.DownloadURL ||
        data.DownloadUrl ||
        data.downloadUrl ||
        data.downloadPath ||
        "";

      if (!url && Array.isArray(data.dispatchList)) {
        const prefix = data.dispatchList[0]?.prefix || "";

        if (prefix && data.downloadPath) {
          url = prefix + data.downloadPath;
        }
      }

      if (!url) {
        lastError = "ANDROID_DOWNLOAD_URL_EMPTY";
        continue;
      }

      if (url.startsWith("//")) {
        url = "https:" + url;
      } else if (url.startsWith("/")) {
        url = "https://www.123pan.cn" + url;
      }

      if (!/^https?:\/\//i.test(url)) {
        lastError = "INVALID_DOWNLOAD_URL";
        continue;
      }

      return url;
    } catch (error) {
      lastError = String(error.message || error)
        .replace(/[^a-zA-Z0-9_-]/g, "_")
        .slice(0, 100);
    }
  }

  throw new Error(lastError);
}

gopeed.events.onResolve(async ctx => {
  try {
    const original = new URL(ctx.req.url);

    const match =
      decodeURIComponent(original.pathname)
        .match(/\/123pan\/([A-Za-z0-9_-]+)/) ||
      original.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);

    if (!match) throw new Error("SHARE_KEY_NOT_FOUND");

    const shareKey = match[1];

    const password =
      original.searchParams.get("pwd") ||
      original.searchParams.get("password") ||
      "";

    const allFiles = await getFolderFiles(
      shareKey,
      password,
      "0",
      ""
    );

    if (!allFiles.length) {
      throw new Error("FOLDER_CONTAINS_NO_FILES");
    }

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
  } catch (error) {
    const message = String(error.message || error)
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 100);

    ctx.res = {
      name: "123Pan Diagnostic",
      files: [{
        name: "API_ERROR_" + message + ".txt",
        size: 1,
        req: {
          url: "https://example.com/"
        }
      }]
    };
  }
});

  const sign = String(
    crc32(`${seconds}|${random}|${path}|android|61|${y}`)
  );

  return `https://www.123pan.cn${path}?${y}=${seconds}-${random}-${sign}`;
}

/* Gọi API Web */
async function apiRequest(path, params, body) {
  const url = new URL(
    "https://yun.123pan.com/b/api/" + path
  );

  if (params) {
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, String(value));
    }
  }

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

  const response = await fetch(signedUrl(url.toString()), {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined
  });

  if (!response.ok) {
    throw new Error("HTTP_" + response.status);
  }

  const json = await response.json();

  if (json.code !== 0 && json.code !== 200) {
    throw new Error(
      "API_" + json.code + "_" + (json.message || "ERROR")
    );
  }

  return json;
}

/* Lấy toàn bộ tệp, bao gồm cả thư mục con */
async function getFolderFiles(
  shareKey,
  password,
  parentId,
  folderPath,
  depth = 0
) {
  if (depth > 15) {
    throw new Error("FOLDER_DEPTH_LIMIT");
  }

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
      shareKey: shareKey,
      SharePwd: password
    });

    const list = json.data?.InfoList || [];

    for (const file of list) {
      const currentPath = folderPath
        ? folderPath + "/" + file.FileName
        : file.FileName;

      // Type = 1 là thư mục
      if (Number(file.Type) === 1) {
        const children = await getFolderFiles(
          shareKey,
          password,
          file.FileId,
          currentPath,
          depth + 1
        );

        results.push(...children);
      } else {
        results.push({
          file: file,
          path: currentPath
        });
      }
    }

    if (
      list.length === 0 ||
      json.data?.Next === "-1" ||
      json.data?.Next === -1
    ) {
      break;
    }

    page++;
  }

  return results;
}

/* Lấy link tải bằng API Android */
async function getDownloadUrl(shareKey, password, file) {
  const paths = [
    "/b/api/v2/share/download/info",
    "/b/api/share/download/info"
  ];

  let lastError = "DOWNLOAD_FAILED";

  for (const path of paths) {
    try {
      const headers = {
        "User-Agent": "123pan/v2.4.0(Android_7.1.2;Xiaomi)",
        "Content-Type": "application/json",
        "Platform": "android",
        "App-Version": "61",
        "X-App-Version": "2.4.0",
        "OSVersion": "Android_7.1.2",
        "DeviceType": "M2101K9C",
        "DeviceName": "Xiaomi",
        "X-Channel": "1004",
        "LoginUUID": "123pan-gopeed-client"
      };

      const body = {
        ShareKey: shareKey,
        FileID: Number(file.FileId),
        S3keyFlag: file.S3KeyFlag || "",
        Size: Number(file.Size || 0),
        Etag: file.Etag || ""
      };

      const response = await fetch(androidSignedUrl(path), {
        method: "POST",
        headers: headers,
        body: JSON.stringify(body)
      });

      if (!response.ok) {
        lastError = "ANDROID_HTTP_" + response.status;
        continue;
      }

      const json = await response.json();

      if (json.code !== 0 && json.code !== 200) {
        lastError = "ANDROID_API_" + json.code;
        continue;
      }

      const data = json.data || {};

      let url =
        data.DownloadURL ||
        data.DownloadUrl ||
        data.downloadUrl ||
        data.downloadPath ||
        "";

      // Một số API trả về prefix riêng
      if (!url && Array.isArray(data.dispatchList)) {
        const prefix = data.dispatchList[0]?.prefix || "";

        if (prefix && data.downloadPath) {
          url = prefix + data.downloadPath;
        }
      }

      if (!url) {
        lastError = "ANDROID_DOWNLOAD_URL_EMPTY";
        continue;
      }

      // Chuyển link tương đối thành link đầy đủ
      if (url.startsWith("//")) {
        url = "https:" + url;
      } else if (url.startsWith("/")) {
        url = "https://www.123pan.cn" + url;
      }

      if (!/^https?:\/\//i.test(url)) {
        lastError = "INVALID_DOWNLOAD_URL";
        continue;
      }

      return url;

    } catch (error) {
      lastError = String(error.message || error)
        .replace(/[^a-zA-Z0-9_-]/g, "_")
        .slice(0, 100);
    }
  }

  throw new Error(lastError);
}

/* Gopeed */
gopeed.events.onResolve(async ctx => {
  try {
    const original = new URL(ctx.req.url);

    const match =
      decodeURIComponent(original.pathname)
        .match(/\/123pan\/([A-Za-z0-9_-]+)/) ||
      original.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);

    if (!match) {
      throw new Error("SHARE_KEY_NOT_FOUND");
    }

    const shareKey = match[1];

    const password =
      original.searchParams.get("pwd") ||
      original.searchParams.get("password") ||
      "";

    // Lấy toàn bộ tệp trong link chia sẻ
    const allFiles = await getFolderFiles(
      shareKey,
      password,
      "0",
      ""
    );

    if (!allFiles.length) {
      throw new Error("FOLDER_CONTAINS_NO_FILES");
    }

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
          url: url,
          headers: {
            "Referer": "https://yun.123pan.com/"
          }
        }
      });
    }

    ctx.res = {
      name: "123Pan",
      files: files
    };

  } catch (error) {
    const message = String(error.message || error)
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 100);

    ctx.res = {
      name: "123Pan Diagnostic",
      files: [{
        name: "API_ERROR_" + message + ".txt",
        size: 1,
        req: {
          url: "https://example.com/"
        }
      }]
    };
  }
});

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
