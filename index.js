
/*
 * 123Pan Gopeed Resolver 1.5.0
 * Public share resolver
 * Rejects share-page URLs and HTML responses.
 */

var BASE = "https://www.123pan.com";
var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

function logInfo(s) {
  gopeed.logger.info("[123Pan] " + s);
}

function fail(s) {
  throw new Error("[123Pan] " + s);
}

function encode(s) {
  return encodeURIComponent(String(s));
}

function parseLink(raw) {
  var u = String(raw || "").trim();
  var m = u.match(/\/s\/([A-Za-z0-9_-]+)/i);

  if (!m) {
    fail("Không tìm thấy mã chia sẻ trong link.");
  }

  var pwd = "";
  var p = u.match(/[?&](?:pwd|password)=([^&#]*)/i);

  if (p) {
    try {
      pwd = decodeURIComponent(p[1].replace(/\+/g, " "));
    } catch (e) {
      pwd = p[1];
    }
  }

  return {
    key: m[1],
    password: pwd
  };
}

function headers(shareKey) {
  return {
    "User-Agent": UA,
    "Accept": "application/json, text/plain, */*",
    "Referer": BASE + "/s/" + shareKey,
    "Origin": BASE,
    "Content-Type": "application/json;charset=UTF-8"
  };
}

async function requestJSON(url, method, body, shareKey) {
  var options = {
    method: method,
    headers: headers(shareKey)
  };

  if (body) {
    options.body = JSON.stringify(body);
  }

  var response;

  try {
    response = await fetch(url, options);
  } catch (e) {
    fail("Không kết nối được 123Pan: " + String(e));
  }

  var raw = await response.text();

  if (!response.ok) {
    fail("HTTP " + response.status + ": " + raw.slice(0, 180));
  }

  var json;

  try {
    json = JSON.parse(raw);
  } catch (e) {
    fail("API trả HTML hoặc dữ liệu không phải JSON: " +
      raw.slice(0, 120).replace(/\s+/g, " "));
  }

  if (!json || Number(json.code) !== 0) {
    var code = json && json.code !== undefined
      ? json.code
      : "UNKNOWN";

    var msg = json && (json.message || json.msg)
      ? (json.message || json.msg)
      : "Không có thông báo từ máy chủ";

    fail("API " + code + ": " + msg);
  }

  return json;
}

async function listFolder(share, parentId) {
  var all = [];
  var page = 1;

  while (page <= 100) {
    var url = BASE +
      "/b/api/share/get" +
      "?limit=100" +
      "&next=1" +
      "&orderBy=share_id" +
      "&orderDirection=desc" +
      "&shareKey=" + encode(share.key) +
      "&SharePwd=" + encode(share.password) +
      "&ParentFileId=" + encode(parentId) +
      "&Page=" + page;

    var json = await requestJSON(
      url,
      "GET",
      null,
      share.key
    );

    var data = json.data || {};
    var list = data.InfoList;

    if (!Array.isArray(list)) {
      fail("API không trả về danh sách InfoList.");
    }

    if (list.length === 0) {
      break;
    }

    for (var i = 0; i < list.length; i++) {
      all.push(list[i]);
    }

    if (list.length < 100) {
      break;
    }

    page++;
  }

  return all;
}

function normalizeDownloadUrl(raw, item) {
  if (!raw || typeof raw !== "string") {
    fail("Không có URL tải cho tệp " + item.FileName);
  }

  var url = raw.trim();

  if (url.indexOf("//") === 0) {
    url = "https:" + url;
  }

  if (!/^https?:\/\/[^ ]+/i.test(url)) {
    fail("URL tải không hợp lệ: " + item.FileName);
  }

  var lower = url.toLowerCase();

  if (
    lower.indexOf("pendingaction=") >= 0 ||
    lower.indexOf(".ehtml") >= 0 ||
    lower.indexOf(".html") >= 0 ||
    lower.indexOf("/s/") >= 0 ||
    lower.indexOf("/b/api/") >= 0 ||
    lower.indexOf("/a/api/") >= 0
  ) {
    fail("123Pan trả về link trang chia sẻ, không phải link tệp: " +
      item.FileName);
  }

  if (/^https?:\/\/(www\.)?123pan\.com\//i.test(url)) {
    fail("URL vẫn trỏ về trang 123Pan: " + item.FileName);
  }

  if (/^https?:\/\/[^/]*\.share\.123pan\.cn\//i.test(url)) {
    fail("URL vẫn trỏ về máy chủ chia sẻ: " + item.FileName);
  }

  return url;
}

function getDispatchUrl(data, item) {
  if (
    !data ||
    !Array.isArray(data.dispatchList) ||
    typeof data.downloadPath !== "string"
  ) {
    return "";
  }

  for (var i = 0; i < data.dispatchList.length; i++) {
    var entry = data.dispatchList[i];

    if (
      entry &&
      typeof entry.prefix === "string" &&
      /^https?:\/\//i.test(entry.prefix)
    ) {
      var prefix = entry.prefix;
      var path = data.downloadPath;

      if (
        prefix.charAt(prefix.length - 1) === "/" &&
        path.charAt(0) === "/"
      ) {
        path = path.substring(1);
      }

      if (
        prefix.charAt(prefix.length - 1) !== "/" &&
        path.charAt(0) !== "/"
      ) {
        path = "/" + path;
      }

      return prefix + path;
    }
  }

  return "";
}

async function getFileDownloadUrl(share, item) {
  if (Number(item.Status) === 104) {
    fail("Tệp đã mất hiệu lực: " + item.FileName);
  }

  var body = {
    Etag: item.Etag || "",
    FileID: Number(item.FileId),
    S3keyFlag: item.S3KeyFlag || "",
    ShareKey: share.key,
    Size: Number(item.Size || 0)
  };

  if (!body.FileID || !body.Etag) {
    fail("Thiếu FileID hoặc Etag: " + item.FileName);
  }

  var url = BASE + "/b/api/share/download/info";

  var json = await requestJSON(
    url,
    "POST",
    body,
    share.key
  );

  var data = json.data || {};
  var direct = data.DownloadURL || data.DownloadUrl || "";

  if (!direct) {
    direct = getDispatchUrl(data, item);
  }

  if (!direct && item.DownloadUrl) {
    direct = item.DownloadUrl;
  }

  return normalizeDownloadUrl(direct, item);
}

function safeName(name) {
  var n = String(name || "123pan_file")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/[. ]+$/g, "");

  if (!n || /\.e?html?$/i.test(n)) {
    fail("Tên tệp không hợp lệ.");
  }

  return n;
}

async function resolveShare(share) {
  var files = [];
  var visited = {};
  var count = 0;

  async function walk(parentId, folderPath, depth) {
    if (depth > 20) {
      fail("Thư mục lồng quá sâu.");
    }

    var key = String(parentId);

    if (visited[key]) {
      return;
    }

    visited[key] = true;

    var entries = await listFolder(share, parentId);

    for (var i = 0; i < entries.length; i++) {
      var item = entries[i];

      if (!item || !item.FileName || item.FileId === undefined) {
        continue;
      }

      count++;

      if (count > 5000) {
        fail("Danh sách vượt quá 5000 mục; dừng để tránh xử lý sai.");
      }

      var name = folderPath
        ? folderPath + "/" + item.FileName
        : String(item.FileName);

      if (Number(item.Type) === 1) {
        logInfo("Đang đọc thư mục: " + name);

        await walk(
          item.FileId,
          name,
          depth + 1
        );
      } else {
        logInfo("Đang lấy link tải: " + name);

        var directUrl = await getFileDownloadUrl(
          share,
          item
        );

        files.push({
          name: safeName(name),
          size: Number(item.Size || 0),
          req: {
            url: directUrl,
            headers: {
              "User-Agent": UA,
              "Referer": BASE + "/s/" + share.key,
              "Accept": "*/*"
            }
          }
        });
      }
    }
  }

  await walk(0, "", 0);

  if (files.length === 0) {
    fail("Không tìm thấy tệp tải được trong link chia sẻ.");
  }

  return files;
}

gopeed.events.onResolve(async function(ctx) {
  try {
    var share = parseLink(ctx.req.url);

    logInfo("Bắt đầu phân tích: " + share.key);

    var files = await resolveShare(share);

    ctx.res = {
      name: "123Pan",
      files: files
    };

    logInfo("Hoàn tất phân tích " + files.length + " tệp.");

  } catch (e) {
    var message = e && e.message
      ? e.message
      : String(e);

    gopeed.logger.error(message);
    throw new Error(message);
  }
});
