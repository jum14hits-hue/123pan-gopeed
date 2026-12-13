
/*
 * 123Pan Gopeed Resolver - 1.4.0
 * Supports public share links and password-protected shares.
 * Does not bypass 123Pan login, traffic limits or permissions.
 */

var API_BASE = "https://yun.123pan.com/b/api";
var ORIGIN = "https://yun.123pan.com";
var USER_AGENT =
  "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";

function crc32(str) {
  var crc = -1;
  for (var i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i);
    for (var j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0);
    }
  }
  return (crc ^ -1) >>> 0;
}

function pad2(n) {
  return n < 10 ? "0" + n : String(n);
}

function signQuery(path) {
  var table = "adefghlmyijnopkqrstubcvwsz";
  var now = new Date(Date.now() + 8 * 60 * 60 * 1000);

  var timeText =
    now.getUTCFullYear() +
    pad2(now.getUTCMonth() + 1) +
    pad2(now.getUTCDate()) +
    pad2(now.getUTCHours()) +
    pad2(now.getUTCMinutes());

  var mapped = "";
  for (var i = 0; i < timeText.length; i++) {
    mapped += table[Number(timeText.charAt(i))];
  }

  var timestamp = String(Math.floor(Date.now() / 1000));
  var random = String(Math.floor(Math.random() * 10000000));
  var timeSign = String(crc32(mapped));

  var data = [
    timestamp,
    random,
    path,
    "web",
    "3",
    timeSign
  ].join("|");

  var dataSign = String(crc32(data));

  return encodeURIComponent(timeSign) + "=" +
    encodeURIComponent(timestamp + "-" + random + "-" + dataSign);
}

function decodeQueryValue(value) {
  try {
    return decodeURIComponent(String(value).replace(/\+/g, " "));
  } catch (e) {
    return String(value);
  }
}

function getParam(url, name) {
  var q = String(url).split("#")[0].split("?")[1] || "";
  var parts = q.split("&");

  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].split("=");
    if (decodeQueryValue(p[0]) === name) {
      return decodeQueryValue(p.slice(1).join("="));
    }
  }
  return "";
}

function parseShareUrl(raw) {
  var url = String(raw || "").trim();

  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Link không hợp lệ.");
  }

  var hostMatch = url.match(/^https?:\/\/([^\/?#]+)/i);
  var host = hostMatch ? hostMatch[1].toLowerCase() : "";

  if (
    host !== "123pan.com" &&
    host !== "www.123pan.com" &&
    !/\.share\.123pan\.cn$/.test(host) &&
    !/\.mshare\.123pan\.cn$/.test(host)
  ) {
    throw new Error("Đây không phải link 123Pan.");
  }

  var path = url.split("?")[0].split("#")[0];
  var match = path.match(/\/s\/([A-Za-z0-9_-]+)/);

  if (!match) {
    match = path.match(/\/123pan\/([A-Za-z0-9_-]+)/);
  }

  if (!match) {
    throw new Error("Không tìm thấy mã chia sẻ trong link.");
  }

  return {
    key: match[1],
    password: getParam(url, "pwd") ||
              getParam(url, "password") || "",
    referer: url
  };
}

function makeApiUrl(path, params) {
  var query = [];

  for (var key in params) {
    if (params.hasOwnProperty(key)) {
      query.push(
        encodeURIComponent(key) + "=" +
        encodeURIComponent(String(params[key]))
      );
    }
  }

  var signature = signQuery(path);
  return API_BASE + path + "?" + query.join("&") +
    (query.length ? "&" : "") + signature;
}

async function apiRequest(path, params, body, share) {
  var url = makeApiUrl(path, params || {});

  var headers = {
    "Accept": "application/json, text/plain, */*",
    "Content-Type": "application/json;charset=UTF-8",
    "Origin": ORIGIN,
    "Referer": ORIGIN + "/",
    "User-Agent": USER_AGENT,
    "Platform": "web",
    "App-Version": "3"
  };

  var response = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: headers,
    body: body ? JSON.stringify(body) : undefined
  });

  var text = await response.text();

  if (!response.ok) {
    throw new Error("HTTP_" + response.status + ": " + text.slice(0, 200));
  }

  var json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(
      "123Pan trả về trang HTML thay vì JSON: " +
      text.slice(0, 160).replace(/\s+/g, " ")
    );
  }

  if (!json || Number(json.code) !== 0) {
    var code = json && json.code !== undefined ? json.code : "UNKNOWN";
    var message = json && (json.message || json.msg)
      ? (json.message || json.msg)
      : "Lỗi API không xác định";

    throw new Error("123PAN_" + code + ": " + message);
  }

  return json;
}

async function getFiles(share, parentId, folder, depth) {
  if (depth > 15) {
    throw new Error("Thư mục lồng quá sâu.");
  }

  var result = [];
  var page = 1;

  while (page <= 100) {
    var json = await apiRequest(
      "/share/get",
      {
        limit: 100,
        next: 0,
        orderBy: "file_id",
        orderDirection: "desc",
        parentFileId: parentId,
        Page: page,
        shareKey: share.key,
        SharePwd: share.password
      },
      null,
      share
    );

    var data = json.data || {};
    var list = Array.isArray(data.InfoList) ? data.InfoList : [];

    if (!list.length) {
      break;
    }

    for (var i = 0; i < list.length; i++) {
      var file = list[i];

      if (!file || !file.FileName || file.FileId === undefined) {
        continue;
      }

      var name = folder
        ? folder + "/" + file.FileName
        : String(file.FileName);

      if (Number(file.Type) === 1) {
        var children = await getFiles(
          share,
          file.FileId,
          name,
          depth + 1
        );
        result = result.concat(children);
      } else {
        result.push({
          file: file,
          name: name
        });
      }
    }

    if (
      String(data.Next) === "-1" ||
      String(data.Next) === "0" ||
      !data.Next
    ) {
      break;
    }

    page++;
  }

  return result;
}

function decodeDownloadUrl(raw) {
  if (!raw || typeof raw !== "string") {
    throw new Error("123Pan không trả về URL tải.");
  }

  var url = raw.trim();

  if (url.indexOf("//") === 0) {
    url = "https:" + url;
  }

  var params = getParam(url, "params");

  if (params) {
    try {
      var decoded = atob(params);
      if (/^https?:\/\//i.test(decoded)) {
        url = decoded;
      }
    } catch (e) {
      // Giữ URL ban đầu nếu params không phải Base64 hợp lệ.
    }
  }

  if (!/^https?:\/\//i.test(url)) {
    throw new Error("URL tải không hợp lệ.");
  }

  if (/123pan\.com\/(s\/|b\/api\/)/i.test(url)) {
    throw new Error("123Pan trả về link trang chia sẻ, không phải link tệp.");
  }

  if (/\.e?html?([?#]|$)/i.test(url)) {
    throw new Error("123Pan trả về HTML, không phải tệp tải.");
  }

  return url;
}

async function getDownloadUrl(share, file) {
  var body = {
    shareKey: share.key,
    SharePwd: share.password,
    etag: file.Etag || "",
    fileId: Number(file.FileId),
    s3keyFlag: file.S3KeyFlag || "",
    size: Number(file.Size || 0)
  };

  if (!body.fileId) {
    throw new Error("FileID không hợp lệ.");
  }

  var json = await apiRequest(
    "/share/download/info",
    {},
    body,
    share
  );

  var data = json.data || {};
  return decodeDownloadUrl(data.DownloadURL || data.DownloadUrl || "");
}

function cleanName(name) {
  var value = String(name || "123pan_file")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/[. ]+$/g, "");

  if (!value || /\.e?html?$/i.test(value)) {
    throw new Error("Tên tệp không hợp lệ.");
  }

  return value;
}

gopeed.events.onResolve(async function(ctx) {
  try {
    var share = parseShareUrl(ctx.req.url);

    gopeed.logger.info("123Pan: bắt đầu phân tích link chia sẻ.");

    var files = await getFiles(share, 0, "", 0);

    if (!files.length) {
      throw new Error("Không tìm thấy tệp. Link có thể hết hạn hoặc không còn quyền truy cập.");
    }

    var output = [];

    for (var i = 0; i < files.length; i++) {
      var item = files[i];

      gopeed.logger.info(
        "123Pan: lấy link tải " + item.name
      );

      var downloadUrl = await getDownloadUrl(
        share,
        item.file
      );

      output.push({
        name: cleanName(item.name),
        size: Number(item.file.Size || 0),
        req: {
          url: downloadUrl,
          headers: {
            "User-Agent": USER_AGENT,
            "Referer": ORIGIN + "/",
            "Accept": "*/*"
          }
        }
      });
    }

    if (!output.length) {
      throw new Error("Không có tệp tải hợp lệ.");
    }

    ctx.res = {
      name: "123Pan",
      files: output
    };

    gopeed.logger.info(
      "123Pan: đã phân tích " + output.length + " tệp."
    );

  } catch (error) {
    var message = String(
      error && error.message ? error.message : error
    );

    gopeed.logger.error("123Pan: " + message);
    throw new Error(message);
  }
});
