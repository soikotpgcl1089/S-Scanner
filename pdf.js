// JPEG page গুলো জুড়ে একটি PDF বানানো। pages: [{ jpg: Uint8Array, w, h (px), pw, ph (pt) }]
function buildPdf(pages) {
  const parts = [], offsets = [];
  let size = 0;
  const put = x => {
    const bytes = typeof x === 'string' ? new TextEncoder().encode(x) : x;
    parts.push(bytes);
    size += bytes.length;
  };
  const obj = (id, dict, stream) => {
    offsets[id] = size;
    put(`${id} 0 obj\n`);
    if (stream) { put(`<<${dict}/Length ${stream.length}>>\nstream\n`); put(stream); put('\nendstream'); }
    else put(`<<${dict}>>`);
    put('\nendobj\n');
  };

  put('%PDF-1.4\n');
  put(new Uint8Array([37, 226, 227, 207, 211, 10]));       // binary ফাইল বোঝানোর চিহ্ন
  obj(1, '/Type/Catalog/Pages 2 0 R');
  obj(2, `/Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}]`);
  pages.forEach((p, i) => {
    const id = 3 + i * 3, w = p.pw.toFixed(2), h = p.ph.toFixed(2);
    obj(id, `/Type/Page/Parent 2 0 R/MediaBox[0 0 ${w} ${h}]/Contents ${id + 1} 0 R/Resources<</XObject<</P ${id + 2} 0 R>>>>`);
    obj(id + 1, '', new TextEncoder().encode(`q ${w} 0 0 ${h} 0 0 cm /P Do Q`));
    obj(id + 2, `/Type/XObject/Subtype/Image/Width ${p.w}/Height ${p.h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode`, p.jpg);
  });

  const xref = size;
  put(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i++) put(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<</Size ${offsets.length}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}
