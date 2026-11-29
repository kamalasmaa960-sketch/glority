// Glority mail relay. Paste in script.google.com (file Code.gs)
var SECRET = 'PUT_A_LONG_RANDOM_TEXT_HERE';

function doPost(e) {
  try {
    var d = JSON.parse(e.postData.contents);
    if (d.secret !== SECRET) return out({ ok: false, error: 'auth' });
    var to = String(d.to || '');
    var code = String(d.code || '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to) || !/^\d{6}$/.test(code)) return out({ ok: false, error: 'bad' });
    if (MailApp.getRemainingDailyQuota() < 1) return out({ ok: false, error: 'quota' });
    MailApp.sendEmail({
      to: to,
      subject: 'كود تأكيد Glority: ' + code,
      body: 'كود التأكيد بتاعك: ' + code + '\nالكود شغال 10 دقايق. لو مش إنتي اللي سجلتي تجاهلي الرسالة.',
      name: 'Glority'
    });
    return out({ ok: true });
  } catch (err) {
    return out({ ok: false, error: 'fail' });
  }
}

function doGet() {
  return out({ ok: true, hello: 'relay is up' });
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// Run this once by hand, to give the script permission to send mail
function authorize() {
  MailApp.getRemainingDailyQuota();
}
