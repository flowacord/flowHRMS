import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth } from "@/lib/auth/api-auth";
import type { InvoiceDoc } from "@/lib/billing/invoice";
import { canManageBilling } from "@/lib/billing/policy";

export const dynamic = "force-dynamic";

/** Every value put into the page goes through this — invoice data includes buyer-entered text. */
function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function rupees(paise: number): string {
  return (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ invoiceId: string }> }
) {
  try {
    // The web's invoice page rule (app/subscription/invoice/[id]/page.tsx):
    // the company's own invoice, for those who manage billing. Paused
    // companies still reach their invoices.
    const auth = await resolveApiAuth(req, { allowPaused: true });
    if (!auth.ok) {
      return new NextResponse(auth.error, { status: auth.status });
    }

    if (!canManageBilling(auth.session)) {
      return new NextResponse(
        "Access denied. Only the company owner and admins can view tax invoices.",
        { status: 403 }
      );
    }

    const { invoiceId } = await params;
    const cleanId = invoiceId.replace(/\.pdf$/i, "");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(cleanId)) {
      return new NextResponse("Tax invoice not found or access denied.", { status: 404 });
    }

    const db = auth.db;
    const payment = await db.billingPayment.findFirst({
      where: {
        tenantId: auth.session.tenant.id,
        OR: [
          ...(/^[0-9a-f-]{36}$/i.test(cleanId) ? [{ id: cleanId }] : []),
          { razorpayPaymentId: cleanId },
          { razorpayOrderId: cleanId },
        ],
      },
    });

    // Only an issued invoice — the snapshot frozen when the payment
    // succeeded — is ever rendered; nothing is made up to fill gaps.
    if (!payment || payment.status !== "PAID" || !payment.invoice) {
      return new NextResponse("Tax invoice not found or access denied.", { status: 404 });
    }

    const inv = payment.invoice as unknown as InvoiceDoc;
    const seller = inv.seller;
    const invoiceNumber = inv.number || cleanId.toUpperCase();
    const taxPaise = (inv.cgstPaise ?? 0) + (inv.sgstPaise ?? 0) + (inv.igstPaise ?? 0);
    const buyerAddress = [inv.buyer?.address, inv.buyer?.city, inv.buyer?.state, inv.buyer?.pincode]
      .filter(Boolean)
      .join(", ");

    const lineRows = (inv.lines ?? [])
      .map(
        (line) => `
          <tr>
            <td><strong>${escapeHtml(line.description)}</strong></td>
            <td>${escapeHtml(line.sac)}</td>
            <td>${escapeHtml(line.quantity)}</td>
            <td>${line.amountPaise < 0 ? "−" : ""}₹${escapeHtml(rupees(Math.abs(line.amountPaise)))}</td>
          </tr>`
      )
      .join("");

    const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8" />
      <title>Tax Invoice - ${escapeHtml(invoiceNumber)}</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; margin: 0; padding: 40px; color: #1E293B; background: #FFFFFF; }
        .header { display: flex; justify-content: space-between; border-bottom: 2px solid #0284C7; padding-bottom: 20px; margin-bottom: 24px; }
        .title { font-size: 24px; font-weight: 800; color: #0284C7; margin: 0; }
        .sub { font-size: 12px; color: #64748B; margin: 4px 0 0 0; }
        .inv-badge { text-align: right; }
        .inv-badge h2 { margin: 0; font-size: 20px; color: #0F172A; }
        .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 24px; }
        .box { background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 8px; padding: 16px; font-size: 13px; line-height: 1.6; }
        .box-title { font-size: 11px; font-weight: 700; text-transform: uppercase; color: #64748B; margin-bottom: 8px; }
        table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
        th { background: #F1F5F9; text-align: left; padding: 10px 14px; font-size: 12px; font-weight: 700; color: #475569; border-bottom: 2px solid #CBD5E1; }
        th:last-child { text-align: right; }
        td { padding: 12px 14px; font-size: 13px; border-bottom: 1px solid #E2E8F0; }
        td:last-child { text-align: right; font-weight: 600; color: #0F172A; }
        .totals { margin-left: auto; width: 300px; margin-bottom: 30px; font-size: 13px; }
        .totals-row { display: flex; justify-content: space-between; padding: 6px 0; color: #475569; }
        .totals-row.grand { font-size: 16px; font-weight: 800; color: #0284C7; border-top: 2px solid #0F172A; padding-top: 10px; margin-top: 6px; }
        .legal { border-top: 1px dashed #CBD5E1; padding-top: 16px; font-size: 11px; color: #64748B; text-align: center; }
      </style>
    </head>
    <body>
      <div class="header">
        <div>
          <h1 class="title">${escapeHtml(seller?.legalName || seller?.tradeName || "FlowHRMS")}</h1>
          ${seller?.tradeName && seller.tradeName !== seller.legalName ? `<p class="sub">Trading as ${escapeHtml(seller.tradeName)}</p>` : ""}
          ${seller?.gstin ? `<p class="sub">GSTIN: ${escapeHtml(seller.gstin)}${seller.state ? ` • State: ${escapeHtml(seller.state)}` : ""}</p>` : ""}
          ${seller?.address ? `<p class="sub">${escapeHtml([seller.address, seller.city, seller.pincode].filter(Boolean).join(", "))}</p>` : ""}
        </div>
        <div class="inv-badge">
          <h2>TAX INVOICE</h2>
          <p class="sub">#${escapeHtml(invoiceNumber)}</p>
          <p class="sub">Date: ${escapeHtml(inv.issuedAt ? new Date(inv.issuedAt).toLocaleDateString("en-IN", { timeZone: auth.session.tenant.timezone }) : "")}</p>
        </div>
      </div>

      <div class="grid">
        <div class="box">
          <div class="box-title">Billed To (Recipient)</div>
          <strong>${escapeHtml(inv.buyer?.name)}</strong><br/>
          GSTIN: ${escapeHtml(inv.buyer?.gstin || "Unregistered (B2C)")}<br/>
          Address: ${escapeHtml(buyerAddress)}<br/>
          Place of supply: ${escapeHtml(inv.placeOfSupply?.state)}${inv.placeOfSupply?.code ? ` (${escapeHtml(inv.placeOfSupply.code)})` : ""}
        </div>
        <div class="box">
          <div class="box-title">Invoice & Payment Summary</div>
          <strong>Status:</strong> PAID<br/>
          <strong>Payment Gateway:</strong> ${escapeHtml(inv.payment?.gateway || "Razorpay")}<br/>
          <strong>Payment ID:</strong> ${escapeHtml(inv.payment?.paymentId)}<br/>
          <strong>Reverse Charge:</strong> No
        </div>
      </div>

      <table>
        <thead>
          <tr>
            <th>Description of Services</th>
            <th>SAC</th>
            <th>Qty</th>
            <th style="text-align: right;">Amount (INR)</th>
          </tr>
        </thead>
        <tbody>
          ${lineRows}
          <tr>
            <td>Goods & Services Tax (GST 18.00%)</td>
            <td>-</td>
            <td>18%</td>
            <td>₹${escapeHtml(rupees(taxPaise))}</td>
          </tr>
        </tbody>
      </table>

      <div class="totals">
        <div class="totals-row"><span>Taxable Value:</span><span>₹${escapeHtml(rupees(inv.subtotalPaise ?? 0))}</span></div>
        <div class="totals-row"><span>Total Tax (18%):</span><span>₹${escapeHtml(rupees(taxPaise))}</span></div>
        <div class="totals-row grand"><span>Total Paid:</span><span>₹${escapeHtml(rupees(inv.totalPaise ?? 0))}</span></div>
      </div>

      <div class="legal">
        ${inv.amountInWords ? `${escapeHtml(inv.amountInWords)}<br/>` : ""}
        This is a digitally issued GST Tax Invoice under CGST Rules r.46.<br/>
        No signature required. Computer-generated on FlowHRMS.
      </div>
    </body>
    </html>
    `;

    const safeName = invoiceNumber.replace(/[^A-Za-z0-9_-]/g, "_");
    return new NextResponse(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": `inline; filename="Invoice_${safeName}.html"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error("[api/v1/billing/invoices]", err);
    return new NextResponse("Couldn't load this invoice. Try again.", { status: 500 });
  }
}
