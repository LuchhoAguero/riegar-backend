const colors = {
  navy: "#0b2e4e",
  green: "#37b36b",
  action: "#206d49",
  background: "#f4f5ef",
  surface: "#ffffff",
  text: "#17324a",
  muted: "#526478",
  line: "#d8e2dc",
  note: "#e9f5ed",
};

const escapeHtml = (value) => value.replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);

function renderAccountEmail({ title, intro, action, detailTitle, detail, footer }) {
  const button = action ? `
    <table role="presentation" border="0" cellspacing="0" cellpadding="0" style="margin:24px 0;">
      <tr>
        <td bgcolor="${colors.action}" style="border-radius:8px;mso-padding-alt:14px 24px;">
          <a href="${escapeHtml(action.url)}" style="display:inline-block;padding:14px 24px;color:#ffffff;background-color:${colors.action};border-radius:8px;font-size:16px;font-weight:700;line-height:20px;text-decoration:none;">
            ${escapeHtml(action.label)}
          </a>
        </td>
      </tr>
    </table>` : "";
  const note = detail ? `
    <table role="presentation" border="0" width="100%" cellspacing="0" cellpadding="0" style="margin-top:24px;">
      <tr>
        <td bgcolor="${colors.note}" style="padding:14px 16px;border-left:3px solid ${colors.action};border-radius:6px;">
          <p style="margin:0 0 4px;color:${colors.navy};font-size:14px;font-weight:700;line-height:20px;">${escapeHtml(detailTitle)}</p>
          <p style="margin:0;color:${colors.text};font-size:14px;line-height:21px;">${escapeHtml(detail)}</p>
        </td>
      </tr>
    </table>` : "";

  const htmlContent = `<!doctype html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:${colors.background};font-family:Arial,Helvetica,sans-serif;">
  <div aria-hidden="true" style="display:none;visibility:hidden;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(intro)}</div>
  <table role="presentation" border="0" width="100%" cellspacing="0" cellpadding="0" bgcolor="${colors.background}">
    <tr>
      <td align="center" style="padding:28px 12px;">
        <!--[if mso]><table role="presentation" width="560" align="center"><tr><td><![endif]-->
        <table role="presentation" border="0" width="100%" cellspacing="0" cellpadding="0" bgcolor="${colors.surface}" style="max-width:560px;border:1px solid ${colors.line};border-radius:12px;">
          <tr>
            <td align="left" bgcolor="${colors.navy}" style="padding:22px 26px;border-bottom:4px solid ${colors.green};border-radius:11px 11px 0 0;">
              <p style="margin:0;color:#ffffff;font-size:29px;font-weight:700;line-height:34px;">Rieg<span style="color:${colors.green};">AR</span></p>
            </td>
          </tr>
          <tr>
            <td align="left" style="padding:28px 26px;color:${colors.text};">
              <h1 style="margin:0 0 10px;color:${colors.navy};font-size:25px;font-weight:700;line-height:32px;">${escapeHtml(title)}</h1>
              <p style="margin:0;font-size:16px;line-height:24px;">${escapeHtml(intro)}</p>
              ${button}
              ${note}
            </td>
          </tr>
          <tr>
            <td align="left" bgcolor="${colors.background}" style="padding:16px 26px;border-top:1px solid ${colors.line};border-radius:0 0 11px 11px;">
              <p style="margin:0;color:${colors.muted};font-size:13px;line-height:20px;">${escapeHtml(footer)}</p>
            </td>
          </tr>
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textContent = [
    `RiegAR · ${title}`,
    intro,
    ...(action ? [`${action.label}:\n${action.url}`] : []),
    ...(detail ? [`${detailTitle}. ${detail}`] : []),
    footer,
  ].join("\n\n");

  return { htmlContent, textContent };
}

module.exports = { renderAccountEmail };
