
function getShareInfo(rawUrl) {
  var url = new URL(rawUrl);
  var match = decodeURIComponent(url.pathname).match(
    /\/123pan\/([A-Za-z0-9_-]+)/
  );

  if (!match) {
    match = url.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);
  }

  if (!match) {
    throw new Error("INVALID_123PAN_SHARE_LINK");
  }

  return {
    key: match[1],
    password:
      url.searchParams.get("pwd") ||
      url.searchParams.get("password") ||
      ""
  };
}

async function requestApi(path, params, body) {
  var url = new URL(
    "https://www.123pan.com/b/api/" + path
  );

  if (params) {
    Object.keys(params).forEach(function (key) {
      url.searchParams.set(key, String(params[key]));
    });
  }

  var headers = {
    "User-Agent": "Mozilla/5.0",
    "Accept": "application/json, text/plain, */*",
    "Origin": "https://www.123pan.com",
    "Referer": "https://www.123pan.com/",
    "Platform": "web",
    "App-Version": "3",
    "Content-Type": "application/json;charset=UTF-8"
  };

  var response = await fetch(url.toString(), {
    method: body ? "POST" : "GET",
    headers: headers,
    body: body ? JSON.stringify(body) : undefined
  });

  var text = await response.text();

  if (!response.ok) {
    throw new Error("HTTP_" + response.status);
  }

  var json;

  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error("SERVER_RETURNED_HTML_NOT_JSON");
  }

  if (json.code !== 0 && json.code !== 200) {
    var message = json.message || "UNKNOWN_ERROR";

    if (json.code === 5112) {
      throw new Error("5112_SHARE_TRAFFIC_INSUFFICIENT");
    }

    if (json.code === 5113) {
      throw new Error("5113_DOWNLOAD_LIMIT");
    }

    throw new Error("API_" + json.code + "_" + message);
  }

  return json;
}

async function getFileList(
  shareKey,
  password,
  parentId,
  folder,
  depth
) {
  if (depth > 15) {
    throw new Error("FOLDER_DEPTH_LIMIT");
  }

  var output = [];
  var page = 1;

  while (page <= 100) {
    var json = await requestApi(
      "share/get",
      {
        limit: 100,
        next: 1,
        orderBy: "share_id",
        orderDirection: "desc",
        shareKey: shareKey,
        SharePwd: password,
        ParentFileId: parentId,
        Page: page
      },
      null
    );

    var list =
      json.data && json.data.InfoList
        ? json.data.InfoList
        : [];

    if (!list.length) {
      break;
    }

    for (var i = 0; i < list.length; i++) {
      var file = list[i];
      var name = folder
        ? folder + "/" + file.FileName
        : file.FileName;

      if (Number(file.Type) === 1) {
        var children = await getFileList(
          shareKey,
          password,
          file.FileId,
          name,
          depth + 1
        );

        output = output.concat(children);
      } else {
        output.push({
          file: file,
          name: name
        });
      }
    }

    if (
      json.data.Next === -1 ||
      json.data.Next === "-1"
    ) {
      break;
    }

    page++;
  }

  return output;
}

async function getDownloadUrl(shareKey, file) {
  var body = {
    Etag: file.Etag || "",
    FileID: Number(file.FileId),
    S3keyFlag: file.S3KeyFlag || "",
    ShareKey: shareKey,
    Size: Number(file.Size || 0)
  };

  var json = await requestApi(
    "share/download/info",
    null,
    body
  );

  var data = json.data || {};
  var url =
    data.DownloadURL ||
    data.DownloadUrl ||
    "";

  if (!url) {
    throw new Error("DOWNLOAD_URL_NOT_FOUND");
  }

  if (url.indexOf("//") === 0) {
    url = "https:" + url;
  }

  if (!/^https?:\/\//i.test(url)) {
    throw new Error("INVALID_DOWNLOAD_URL");
  }

  return url;
}

gopeed.events.onResolve(async function (ctx) {
  try {
    var share = getShareInfo(ctx.req.url);

    var files = await getFileList(
      share.key,
      share.password,
      0,
      "",
      0
    );

    if (!files.length) {
      throw new Error("NO_FILES_FOUND");
    }

    var result = [];

    for (var i = 0; i < files.length; i++) {
      var item = files[i];
      var downloadUrl = await getDownloadUrl(
        share.key,
        item.file
      );

      result.push({
        name: item.name,
        size: Number(item.file.Size || 0),
        req: {
          url: downloadUrl,
          headers: {
            "Referer": "https://www.123pan.com/"
          }
        }
      });
    }

    ctx.res = {
      name: "123Pan",
      files: result
    };

  } catch (error) {
    gopeed.logger.error(
      "123Pan resolver failed: " +
      String(error.message || error)
    );

    throw error;
  }
});
