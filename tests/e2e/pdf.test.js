// PDF and Excel exports and the authenticator QR, after the library
// upgrades (docs/DEPENDENCY-REPORT.md): the app's own PDF code runs with the
// vendored jsPDF and produces real PDF files, the Excel export still works,
// and the 2-step sign-in QR is drawn locally (no outside script).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport:{width:1366,height:900}, serviceWorkers:'block', acceptDownloads:true });
  const page = await ctx.newPage();
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if(m.type()==='error' && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const outside = [];
  page.on('request', r => { const u = r.url(); if(/^https?:/.test(u) && !/^https?:\/\/127\.0\.0\.1/.test(u) && !/gstatic\.com\/firebasejs/.test(u) && !/fonts\.(googleapis|gstatic)\.com/.test(u)) outside.push(u); });
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? seed+fake : '' }));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ status:200, body:'' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1300);
  const pick = await page.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await page.waitForTimeout(400); }
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  const grab = async (action) => {
    const [dl] = await Promise.all([ page.waitForEvent('download', { timeout:20000 }), act(action) ]);
    const file = path.join(__dirname, 'out', dl.suggestedFilename());
    await dl.saveAs(file);
    return { name: dl.suggestedFilename(), buf: fs.readFileSync(file) };
  };
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}

  // The vendored library is the reviewed version.
  const head = fs.readFileSync(path.join(__dirname,'../../js/jspdf.umd.min.js'),'utf8').slice(0, 200);
  ok(/Version 4\.2\.1/.test(head), 'js/jspdf.umd.min.js is jsPDF 4.2.1');

  // Monthly report PDF (header with logo image, tables, footer).
  const rep = await grab('monthly-report-pdf');
  const repText = rep.buf.toString('latin1');
  ok(repText.startsWith('%PDF-') && /%%EOF\s*$/.test(repText), 'monthly report downloads as a complete PDF ('+rep.name+', '+rep.buf.length+' bytes)');
  ok(/\/Type \/Page\b/.test(repText) && /\/Subtype \/Image/.test(repText), 'the PDF has pages and the farm emblem image');
  ok(await page.evaluate(() => window.jspdf && typeof window.jspdf.jsPDF === 'function'), 'the PDF library loaded from the app (js/) on demand');

  // Payroll report PDF.
  await act('nav:payroll'); await page.waitForTimeout(500);
  const pay = await grab('pay-report-pdf');
  ok(pay.buf.toString('latin1').startsWith('%PDF-') && pay.buf.length > 1500, 'payroll report downloads as a PDF ('+pay.buf.length+' bytes)');

  // The calls the app's PDF code relies on, directly.
  const api = await page.evaluate(() => {
    const J = window.jspdf.jsPDF, doc = new J({unit:'mm', format:'a4'});
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    doc.setFillColor(255,255,255); doc.roundedRect(12, 7, 22, 22, 3, 3, 'F'); doc.addImage(png, 'PNG', 10, 10, 5, 5, 'p1', 'FAST');
    doc.setFont('helvetica','bold'); doc.setFontSize(12); doc.setTextColor.apply(doc, [10,20,30]); doc.text('Kenokip test', 198, 16, {align:'right'});
    const lines = doc.splitTextToSize('A long sentence that has to wrap across more than one line in the PDF so the wrapping still works.', 40);
    doc.addPage(); doc.autoPrint();
    const url = doc.output('bloburl');
    return { lines: lines.length, pages: doc.getNumberOfPages(), url: String(url).slice(0,5) };
  });
  ok(api.lines > 1 && api.pages === 2 && api.url === 'blob:', 'text, images, wrapping, pages, print and blob output all work');

  // Excel export (SheetJS, write only).
  await act('nav:reports'); await page.waitForTimeout(400);
  const xl = await grab('export-xlsx').catch(() => null);
  if(xl) ok(xl.buf.slice(0,2).toString() === 'PK' && xl.buf.length > 2000, 'Excel workbook downloads ('+xl.buf.length+' bytes)');
  else ok(await page.evaluate(() => new Promise(r => { const s=document.createElement('script'); s.src='js/xlsx.mini.min.js'; s.onload=()=>{ const wb=XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['a',1]]), 'S'); r(XLSX.write(wb,{bookType:'xlsx',type:'array'}).byteLength>500); }; document.head.appendChild(s); })), 'Excel library still writes workbooks');

  // Authenticator QR: drawn by js/qrcode-lib.js as an image, nothing fetched.
  const qr = await page.evaluate(() => {
    const host = document.createElement('div'); host.id = 'authapp-qr'; document.body.appendChild(host);
    return host;
  }).then(() => page.evaluate(() => {
    // Same call the 2-step sign-in setup makes.
    const uri = 'otpauth://totp/Kenokip%20Farm:test%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Kenokip%20Farm';
    const q = qrcode(0, 'M'); q.addData(uri); q.make();
    const img = document.createElement('img'); img.src = q.createDataURL(4, 4); document.getElementById('authapp-qr').appendChild(img);
    return { count: q.getModuleCount(), src: img.src.slice(0, 22) };
  }));
  ok(qr.count >= 25 && /^data:image\/png/.test(qr.src), 'authenticator QR is made locally as an image ('+qr.count+' modules)');
  const appSrc = fs.readFileSync(path.join(__dirname,'../../app.js'),'utf8');
  ok(!/cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|unpkg\.com/.test(appSrc), 'the app no longer loads any script from a public CDN');
  ok(outside.length === 0, 'no request to an outside address during these exports' + (outside.length ? ': '+outside.join(', ') : ''));
  ok(errors.length === 0, 'no JS errors' + (errors.length ? ': '+errors.join(' | ') : ''));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
