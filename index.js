
gopeed.events.onResolve(async ctx => {
  ctx.res = {
    name: "123Pan Extension Test",
    files: [
      {
        name: "EXTENSION_CALLED.txt",
        size: 1,
        req: {
          url: "https://example.com/extension-test.txt"
        }
      }
    ]
  };
});
