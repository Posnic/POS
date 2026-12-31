module.exports = async ({
  app,
  p,
  wait,
  fill,
  click,
  shot,
  login,
  inspect,
  out,
  email,
  pw,
  assert,
}) => {
  await click("#chooseLocalBtn");
  await fill("#qBusinessName", "QA Release 0539");
  await fill("#qEmail", email);
  await fill("#qPassword", pw);
  await fill("#qConfirmPassword", pw);
  await p.evaluate(() => {
    const c = document.querySelector("#qCountry");
    c.value = "United Arab Emirates";
    c.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await wait(700);
  await fill("#qState", "Dubai");
  await fill("#qCity", "Dubai");
  await fill("#qTimezone", "Asia/Dubai");
  await p.locator("#qDemoData").uncheck();
  await click("#qCreateBtn");
  await click("#recoverySaved");
  await click("#recoveryContinue");
  await login();
  await inspect();
};
