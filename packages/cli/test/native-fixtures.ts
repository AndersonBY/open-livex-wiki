import { crc32, deflateRawSync } from "node:zlib";

function archive(entries: Record<string, string | Buffer>) {
  const local: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const data = Buffer.from(value),
      filename = Buffer.from(name);
    const method = typeof value === "string" ? 8 : 0;
    const compressed = method === 8 ? deflateRawSync(data) : data;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50);
    dir.writeUInt16LE(20, 4);
    header.copy(dir, 6, 4, 30);
    dir.writeUInt32LE(offset, 42);
    local.push(header, filename, compressed);
    central.push(dir, filename);
    offset += header.length + filename.length + compressed.length;
  }
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22),
    count = Object.keys(entries).length;
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

export const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=",
  "base64",
);
export function docx(image: Buffer) {
  const para = (text: string, style?: string) =>
    `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`;
  return archive({
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Target="word/document.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"/></Relationships>',
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${para("Workshop Notes", "Title")}${para("Retain this document for the next inspection and circulate the complete copy to all operators.").repeat(200)}${para("Calibration", "Heading 1")}${para("Keep temperature &lt; 30 &amp; check &#x3b1;.")}<w:tbl><w:tr><w:tc>${para("Setting")}</w:tc></w:tr><w:tr><w:tc>${para("Cold")}</w:tc></w:tr></w:tbl><w:p><w:r><w:drawing><a:blip r:embed="img"/></w:drawing></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="media/view.png" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Id="img"/></Relationships>',
    "word/media/view.png": image,
  });
}

export function pdf(pages: (string | null)[], rasterWidths: number[] = []) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, idx) => `${4 + idx * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const rasterRefs = rasterWidths.map((_, i) => `/Img${i} ${4 + pages.length * 2 + i} 0 R`);
  for (const text of pages) {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 500] /Resources << /Font << /F1 3 0 R >> /XObject << ${rasterRefs.join(" ")} >> >> /Contents ${objects.length + 2} 0 R >>`,
    );
    const stream =
      text === null
        ? [
            "q 20 0 0 20 10 10 cm BI /W 1 /H 1 /CS /G /BPC 8 /F /AHx ID FF> EI Q",
            ...rasterWidths.map((_, i) => `/Img${i} Do`),
          ].join("\n")
        : text
          ? `BT /F1 12 Tf 40 400 Td (${text}) Tj ET`
          : "";
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  for (const width of rasterWidths) {
    const pixels = "75".repeat(width) + ">";
    objects.push(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${pixels.length} >>\nstream\n${pixels}\nendstream`,
    );
  }
  return buildPdf(objects);
}

export function buildPdf(objects: string[]) {
  let output = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f \n"];
  for (const [idx, obj] of objects.entries()) {
    offsets.push(`${String(output.length).padStart(10, "0")} 00000 n \n`);
    output += `${idx + 1} 0 obj\n${obj}\nendobj\n`;
  }
  return Buffer.from(
    `${output}xref\n0 ${offsets.length}\n${offsets.join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${output.length}\n%%EOF\n`,
  );
}
