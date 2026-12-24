import PDFDocument from "pdfkit";

import type { BookingDocument } from "../types/models.js";

/** CaterPro brand palette (mirrors caterpro-client/app/globals.css). */
const BRAND = {
  green: "#173F35",
  greenDark: "#12382F",
  cream: "#F6F0E5",
  terracotta: "#D97745",
  ink: "#24352F",
  muted: "#777F79",
  border: "#E8E3D9",
  white: "#FFFFFF",
} as const;

const PAGE_MARGIN = 46;
const BOTTOM_MARGIN = 56;

function formatDate(value: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(value);
}

function formatDateTime(value: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(value) + " UTC";
}

function formatMoney(amount: number): string {
  return `${new Intl.NumberFormat("en-BD", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)} BDT`;
}

/** Draws the CaterPro chef-hat mark using vector paths. */
function drawChefHat(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  size: number,
  color: string
): void {
  const p = (ratio: number) => x + ratio * size;
  const q = (ratio: number) => y + ratio * size;

  doc
    .path(
      [
        `M ${p(0.18)} ${q(0.70)}`,
        `C ${p(0.03)} ${q(0.66)}, ${p(0.06)} ${q(0.40)}, ${p(0.22)} ${q(0.39)}`,
        `C ${p(0.19)} ${q(0.16)}, ${p(0.43)} ${q(0.08)}, ${p(0.51)} ${q(0.25)}`,
        `C ${p(0.61)} ${q(0.07)}, ${p(0.86)} ${q(0.19)}, ${p(0.79)} ${q(0.41)}`,
        `C ${p(0.96)} ${q(0.45)}, ${p(0.95)} ${q(0.69)}, ${p(0.82)} ${q(0.70)}`,
        `L ${p(0.82)} ${q(0.88)}`,
        `L ${p(0.18)} ${q(0.88)}`,
        "Z",
      ].join(" ")
    )
    .fill(color);

  doc
    .save()
    .strokeColor(BRAND.cream)
    .lineWidth(Math.max(0.8, size * 0.025))
    .moveTo(p(0.18), q(0.73))
    .lineTo(p(0.82), q(0.73))
    .stroke()
    .restore();
}

function ensureSpace(doc: PDFKit.PDFDocument, height: number): void {
  const bottom = doc.page.height - BOTTOM_MARGIN;
  if (doc.y + height > bottom) {
    doc.addPage();
  }
}

function sectionTitle(doc: PDFKit.PDFDocument, title: string): void {
  ensureSpace(doc, 44);
  doc
    .moveDown(0.6)
    .rect(PAGE_MARGIN, doc.y, 3, 14)
    .fill(BRAND.terracotta);
  const y = doc.y - 1;
  doc
    .fillColor(BRAND.green)
    .font("Helvetica-Bold")
    .fontSize(11)
    .text(title.toUpperCase(), PAGE_MARGIN + 12, y, {
      characterSpacing: 0.8,
    });
  doc.y = Math.max(doc.y, y + 20);
  doc
    .moveTo(PAGE_MARGIN, doc.y)
    .lineTo(doc.page.width - PAGE_MARGIN, doc.y)
    .strokeColor(BRAND.border)
    .lineWidth(0.75)
    .stroke();
  doc.moveDown(0.5);
}

function fieldRow(
  doc: PDFKit.PDFDocument,
  label: string,
  value: string,
  options: { bold?: boolean; accent?: boolean } = {}
): void {
  const labelWidth = 170;
  const valueX = PAGE_MARGIN + labelWidth;
  const valueWidth = doc.page.width - PAGE_MARGIN - valueX;
  const valueFont = options.bold ? "Helvetica-Bold" : "Helvetica";
  const lineHeight = 14;
  const wrappedLines = doc
    .font(valueFont)
    .fontSize(options.bold ? 11 : 10)
    .heightOfString(value, { width: valueWidth }) / lineHeight;
  const rowHeight = Math.max(20, Math.ceil(wrappedLines) * lineHeight + 6);

  ensureSpace(doc, rowHeight + 4);
  const y = doc.y;

  doc
    .font("Helvetica")
    .fontSize(9)
    .fillColor(BRAND.muted)
    .text(label, PAGE_MARGIN, y + 2, { width: labelWidth - 12 });

  doc
    .font(valueFont)
    .fontSize(options.bold ? 11 : 10)
    .fillColor(options.accent ? BRAND.terracotta : BRAND.ink)
    .text(value, valueX, y + 1, { width: valueWidth, lineGap: 2 });

  doc.y = y + rowHeight;
}

/** Renders a customer's approved booking confirmation as a printable PDF. */
export async function renderBookingConfirmationPdf(
  booking: BookingDocument,
  generatedAt: Date
): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "A4",
    margin: PAGE_MARGIN,
    bufferPages: true,
    info: {
      Title: `CaterPro Booking Confirmation — ${booking.bookingNumber}`,
      Author: "CaterPro",
      Subject: `Approved catering booking ${booking.bookingNumber}`,
      Creator: "CaterPro",
    },
  });

  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const drawHeader = () => {
    doc
      .rect(0, 0, doc.page.width, 108)
      .fill(BRAND.green)
      .rect(0, 104, doc.page.width, 4)
      .fill(BRAND.terracotta);

    drawChefHat(doc, PAGE_MARGIN, 22, 40, BRAND.terracotta);

    doc
      .font("Times-Bold")
      .fontSize(26)
      .fillColor(BRAND.cream)
      .text("CaterPro", PAGE_MARGIN + 50, 26);
    doc
      .font("Helvetica")
      .fontSize(8.5)
      .fillColor("#C3D7CD")
      .text("Exceptional Catering. Unforgettable Moments.", PAGE_MARGIN + 51, 60);

    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor(BRAND.cream)
      .text("BOOKING CONFIRMATION", PAGE_MARGIN, 83, { align: "left" });
    doc
      .font("Helvetica")
      .fontSize(9)
      .fillColor("#C3D7CD")
      .text(booking.bookingNumber, doc.page.width - PAGE_MARGIN - 170, 84, {
        width: 170,
        align: "right",
      });

    doc.y = 128;
  };

  const drawFooter = () => {
    const y = doc.page.height - 44;
    doc
      .moveTo(PAGE_MARGIN, y - 10)
      .lineTo(doc.page.width - PAGE_MARGIN, y - 10)
      .strokeColor(BRAND.border)
      .lineWidth(0.6)
      .stroke();
    doc
      .font("Helvetica")
      .fontSize(8)
      .fillColor(BRAND.muted)
      .text(
        `CaterPro • Official Booking Confirmation • ${booking.bookingNumber}`,
        PAGE_MARGIN,
        y,
        { width: doc.page.width - PAGE_MARGIN * 2, align: "center" }
      );
  };

  doc.on("pageAdded", () => {
    drawHeader();
  });

  drawHeader();

  sectionTitle(doc, "Booking Information");
  fieldRow(doc, "Booking ID", booking.bookingNumber, { bold: true });
  fieldRow(doc, "Customer Name", booking.customerName);
  fieldRow(doc, "Catering Manager / Business", booking.managerName);
  fieldRow(doc, "Booking Status", booking.status, { bold: true });
  fieldRow(doc, "Payment Status", booking.paymentStatus);
  fieldRow(doc, "Document Generation Date", formatDateTime(generatedAt));

  sectionTitle(doc, "Package & Event Details");
  fieldRow(doc, "Package Name", booking.packageSnapshot.name, { bold: true });
  fieldRow(doc, "Package Description", booking.packageSnapshot.description);
  fieldRow(doc, "Event Type", booking.eventType);
  fieldRow(doc, "Event Date", formatDate(booking.eventDate));
  fieldRow(doc, "Event Location", booking.location);
  fieldRow(doc, "Guest Count", String(booking.guestCount));
  fieldRow(
    doc,
    "Fixed Price Per Person",
    formatMoney(booking.packageSnapshot.pricePerPerson)
  );
  fieldRow(doc, "Total Booking Amount", formatMoney(booking.totalAmount), {
    bold: true,
    accent: true,
  });

  sectionTitle(doc, "Included Menu Items");
  const menuItems = booking.packageSnapshot.menuItems ?? [];
  if (menuItems.length === 0) {
    doc
      .font("Helvetica")
      .fontSize(10)
      .fillColor(BRAND.muted)
      .text("No menu items are listed for this package.", PAGE_MARGIN, doc.y);
  } else {
    menuItems.forEach((item, index) => {
      const name = `${index + 1}. ${item.name}`;
      const detail = [item.foodCategory, item.description]
        .filter(Boolean)
        .join(" — ");
      const estimatedHeight =
        doc.font("Helvetica-Bold").fontSize(10).heightOfString(name, {
          width: 230,
        }) +
        doc.font("Helvetica").fontSize(9).heightOfString(detail, {
          width: doc.page.width - PAGE_MARGIN * 2 - 250,
        }) +
        14;
      ensureSpace(doc, estimatedHeight);
      const y = doc.y;

      doc
        .font("Helvetica-Bold")
        .fontSize(10)
        .fillColor(BRAND.green)
        .text(name, PAGE_MARGIN, y, { width: 230 });
      doc
        .font("Helvetica")
        .fontSize(9)
        .fillColor(BRAND.ink)
        .text(detail, PAGE_MARGIN + 250, y, {
          width: doc.page.width - PAGE_MARGIN * 2 - 250,
        });

      doc.y = Math.max(doc.y, y + 26);
      doc
        .moveTo(PAGE_MARGIN, doc.y - 4)
        .lineTo(doc.page.width - PAGE_MARGIN, doc.y - 4)
        .strokeColor(BRAND.border)
        .lineWidth(0.5)
        .stroke();
    });
  }

  ensureSpace(doc, 62);
  doc.moveDown(0.8);
  doc
    .roundedRect(PAGE_MARGIN, doc.y, doc.page.width - PAGE_MARGIN * 2, 44, 6)
    .fill(BRAND.cream);
  const noteY = doc.y;
  doc
    .font("Helvetica-Bold")
    .fontSize(9)
    .fillColor(BRAND.green)
    .text("Fixed Package Pricing", PAGE_MARGIN + 14, noteY + 8);
  doc
    .font("Helvetica")
    .fontSize(8.5)
    .fillColor(BRAND.muted)
    .text(
      "This document reflects the actual approved booking and its fixed package pricing. CaterPro does not support price negotiation or custom quotations.",
      PAGE_MARGIN + 14,
      noteY + 21,
      { width: doc.page.width - PAGE_MARGIN * 2 - 28 }
    );

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    drawFooter();
  }

  doc.end();
  return finished;
}
