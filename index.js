/*
 * 123Pan Fixed for Gopeed - 1.3.3
 *
 * Validates 123Pan API responses and refuses to resolve share/HTML pages
 * as downloadable files. This does not bypass login or server-side limits.
 */

function getShareInfo(rawUrl) {
  var url;
  try {
    url = new URL(rawUrl);
  } catch (e) {
    throw new Error("INVALID_SHARE_URL");
  }

  var host = String(url.hostname || "").toLowerCase();
  if (
    host !== "123pan.com" &&
    host !== "www.123pan.com" &&
    !/\.share\.123pan\.cn$/.test(host) &&
    !/\.mshare\.123pan\.cn$/.test(host)
  ) {
    throw new Error("NOT_A_123PAN_LINK");
  }

  var path;
  try {
    path = decodeURIComponent(url.pathname);
  } catch (e) {
    path = url.pathname;
  }

  var match = path.match(/\/s\/([A-Za-z0-9_-]+)/);
  if (!match) {
    match = path.match(/\/123pan\/([A-Za-z0-9_-]+)/);
  }
  if (!match) {
    throw new Error("INVALID_123PAN_SHARE_LINK");
  }

  return {
    key: match[1],
    password: url.searchParams.get("pwd") ||
              url.searchParams.get("password") || "",
    referer: url.toString()
  };
}

function apiError(code, message) {
  var c = String(code === undefined || code === null ? "" : code);
  var m = String(message || "Unknown 123Pan error");

  if (c === "5112") {
    return new Error("123PAN_5112: Share download traffic is insufficient. The share owner must resolve this on 123Pan.");
  }
  if (c === "5113") {
    return new Error("123PAN_5113: Download limit reached.");
  }
  if (c === "401" || c === "403") {
    return new Error("123PAN_AUTH_REQUIRED: 123Pan requires authorization.");
  }
  if (c === "404") {
    return new Error("123PAN_SHARE_OR_FILE_NOT_FOUND");
  }
  return new Error("123PAN_API_ERROR_" + c + ": " + m);
}

function isTemporaryError(message) {
  var s = String(message || "").toLowerCase();
  return s.indexOf("timeout") >= 0 ||
         s.indexOf("network") >= 0 ||
         s.indexOf("connection") >= 0 ||
         s.indexOf("http_5") >= 0;
}

async function requestApi(path, params, body, share) {
  var url = new URL("https://www.123pan.com/b/api/" + path);

  if (params) {
    Object.keys(params).forEach(function (key) {
      if (params[key] !== undefined && params[key] !== null) {
        url.searchParams.set(key, String(params[key]));
      }
    });
  }

  var headers = {
    "User-Agent": "Mozilla/5.0 (Linux; Android 17) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Origin": "https://www.123pan.com",
    "Referer": share && share.referer ? share.referer : "https://www.123pan.com/",
    "Platform": "web",
    "App-Version": "3",
    "Content-Type": "application/json;charset=UTF-8"
  };

  var lastError;
  for (var attempt = 0; attempt < 3; attempt++) {
    try {
      var response = await fetch(url.toString(), {
        method: body ? "POST" : "GET",
        headers: headers,
        body: body ? JSON.stringify(body) : undefined
      });

      var responseText = await response.text();
      if (!response.ok) {
        var httpError = new Error("HTTP_" + response.status);
        if (response.status >= 500 && attempt < 2) {
          lastError = httpError;
          continue;
        }
        throw httpError;
      }

      var json;
      try {
        json = JSON.parse(responseText);
      } catch (e) {
        throw new Error("123PAN_RETURNED_HTML_OR_NON_JSON_AT_" + path +
          ": " + responseText.slice(0, 120).replace(/\s+/g, " "));
      }

      if (!json || (String(json.code) !== "0" && String(json.code) !== "200")) {
        throw apiError(json ? json.code : "EMPTY_RESPONSE",
          json ? (json.message || json.msg) : "Empty API response");
      }
      return json;
    } catch (error) {
      lastError = error;
      var message = String(error && error.message ? error.message : error);
      if (attempt < 2 && isTemporaryError(message)) {
        continue;
      }
      throw error;
    }
  }
  throw lastError || new Error("123PAN_REQUEST_FAILED");
}

async function getFileList(share, parentId, folder, depth) {
  if (depth > 15) {
    throw new Error("FOLDER_DEPTH_LIMIT");
  }

  var output = [];
  var page = 1;

  while (page <= 100) {
    var json = await requestApi("share/get", {
      limit: 100,
      next: 1,
      orderBy: "share_id",
      orderDirection: "desc",
      shareKey: share.key,
      SharePwd: share.password,
      ParentFileId: parentId,
      Page: page
    }, null, share);

    var data = json.data || {};
    var list = Array.isArray(data.InfoList) ? data.InfoList : [];
    if (!list.length) break;

    for (var i = 0; i < list.length; i++) {
      var file = list[i] || {};
      if (!file.FileName || file.FileId === undefined || file.FileId === null) {
        continue;
      }

      var name = folder ? folder + "/" + String(file.FileName) : String(file.FileName);
      if (Number(file.Type) === 1) {
        output = output.concat(await getFileList(share, file.FileId, name, depth + 1));
      } else {
        output.push({ file: file, name: name });
      }
    }

    if (data.Next === -1 || data.Next === "-1" ||
        data.Next === 0 || data.Next === "0") {
      break;
    }
    page++;
  }
  return output;
}

function normalizeDownloadUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("123PAN_DOWNLOAD_URL_MISSING");
  }

  var value = raw.trim();
  if (value.indexOf("//") === 0) value = "https:" + value;

  var parsed;
  try {
    parsed = new URL(value);
  } catch (e) {
    throw new Error("123PAN_DOWNLOAD_URL_INVALID");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("123PAN_DOWNLOAD_URL_INVALID_PROTOCOL");
  }

  var host = String(parsed.hostname || "").toLowerCase();
  var path = String(parsed.pathname || "").toLowerCase();

  if ((host === "www.123pan.com" || host === "123pan.com") &&
      (path.indexOf("/s/") === 0 || path.indexOf("/b/api/") === 0)) {
    throw new Error("123PAN_RETURNED_SHARE_PAGE_NOT_FILE_URL");
  }
  if (/\.ehtml?$/.test(path) || /\.html?$/.test(path)) {
    throw new Error("123PAN_RETURNED_HTML_URL_NOT_FILE_URL");
  }
  return parsed.toString();
}

async function getDownloadUrl(share, file) {
  var body = {
    Etag: file.Etag || "",
    FileID: Number(file.FileId),
    S3keyFlag: file.S3KeyFlag || "",
    ShareKey: share.key,
    Size: Number(file.Size || 0)
  };

  if (!body.FileID || !isFinite(body.FileID)) {
    throw new Error("123PAN_FILE_ID_INVALID");
  }

  var json = await requestApi("share/download/info", null, body, share);
  var data = json.data || {};
  return normalizeDownloadUrl(
    data.DownloadURL || data.DownloadUrl || data.downloadUrl || ""
  );
}

function safeFileName(name) {
  var value = String(name || "123pan_download").replace(/[\\/:*?"<>|]/g, "_");
  value = value.replace(/[. ]+$/g, "");
  if (!value || /\.ehtml?$/i.test(value) || /\.html?$/i.test(value)) {
    throw new Error("INVALID_OR_HTML_FILENAME: " + value);
  }
  return value;
}

gopeed.events.onResolve(async function (ctx) {
  try {
    var share = getShareInfo(ctx.req.url);
    gopeed.logger.info("123Pan: reading shared file list");

    var files = await getFileList(share, 0, "", 0);
    if (!files.length) {
      throw new Error("123PAN_NO_FILES_FOUND_OR_SHARE_NOT_ACCESSIBLE");
    }

    var result = [];
    for (var i = 0; i < files.length; i++) {
      var item = files[i];
      gopeed.logger.info("123Pan: resolving " + item.name);

      var downloadUrl = await getDownloadUrl(share, item.file);
      result.push({
        name: safeFileName(item.name),
        size: Number(item.file.Size || 0),
        req: {
          url: downloadUrl,
          headers: {
            "User-Agent": "Mozilla/5.0 (Linux; Android 17) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36",
            "Referer": share.referer,
            "Accept": "*/*"
          }
        }
      });
    }

    if (!result.length) throw new Error("123PAN_NO_DOWNLOADABLE_FILES");

    ctx.res = { name: "123Pan", files: result };
    gopeed.logger.info("123Pan: resolved " + result.length + " file(s)");
  } catch (error) {
    var message = String(error && error.message ? error.message : error);
    gopeed.logger.error("123Pan resolver failed: " + message);
    throw new Error(message);
  }
});
