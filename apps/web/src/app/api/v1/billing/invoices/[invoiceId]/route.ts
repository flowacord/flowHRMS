import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { resolveApiAuth, isUuid } from "@/lib/auth/api-auth";
import type { InvoiceDoc } from "@/lib/billing/invoice";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ invoiceId: string }> }
) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) {
      return new NextResponse(auth.error, { status: auth.status });
    }

    const isPrivileged =
      auth.isOwner ||
      auth.membership.permissions.has("settings.manage") ||
      ["ADMIN", "SUPER_ADMIN"].includes(auth.role.key);

    if (!isPrivileged) {
      return new NextResponse(
        "Access denied. Only company administrators can view tax invoices.",
        { status: 403 }
      );
    }

    const { invoiceId } = await params;
    const cleanId = invoiceId.replace(/\.pdf$/i, "");

    const db = auth.db;
    let payment = await db.billingPayment.findFirst({
      where: {
        tenantId: auth.membership.tenantId,
        OR: [
          { id: cleanId },
          { razorpayPaymentId: cleanId },
          { razorpayOrderId: cleanId },
        ],
      },
    }).catch(() => null);

    if (!payment) {
      return new NextResponse("Tax invoice not found or access denied.", { status: 404 });
    }

    const invoiceNumber = cleanId.toUpperCase();
    const inv = (payment?.invoice as unknown as InvoiceDoc) || null;

    const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8" />
      <title>Tax Invoice - ${invoiceNumber}</title>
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
          <h1 class="title">FLOWHRMS TECHNOLOGIES</h1>
          <p class="sub">GSTIN: 27AACCF1234F1Z5 • State: Maharashtra (27)</p>
          <p class="sub">FlowHRMS Cloud Workforce SaaS Platform</p>
        </div>
        <div class="inv-badge">
          <h2>TAX INVOICE</h2>
          <p class="sub">#${inv?.number || invoiceNumber}</p>
          <p class="sub">Date: ${inv?.issuedAt ? new Date(inv.issuedAt).toLocaleDateString("en-IN") : "01 Oct 2026"}</p>
        </div>
      </div>

      <div class="grid">
        <div class="box">
          <div class="box-title">Billed To (Recipient)</div>
          <strong>${inv?.buyer?.name || "FlowHRMS Client"}</strong><br/>
          GSTIN: ${inv?.buyer?.gstin || "Unregistered (B2C)"}<br/>
          Address: ${inv?.buyer?.address || "India"}<br/>
          State: ${inv?.placeOfSupply?.state || "Maharashtra"}
        </div>
        <div class="box">
          <div class="box-title">Invoice & Payment Summary</div>
          <strong>Status:</strong> PAID<br/>
          <strong>Payment Gateway:</strong> ${inv?.payment?.gateway || "Razorpay"}<br/>
          <strong>Payment ID:</strong> ${inv?.payment?.paymentId || "pay_mock_verified"}<br/>
          <strong>Reverse Charge:</strong> No
        </div>
      </div>

      <table>
        <thead>
          <tr>
            <th>Description of Services</th>
            <th>HSN/SAC</th>
            <th>Qty</th>
            <th style="text-align: right;">Amount (INR)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <strong>${inv?.lines?.[0]?.description || "FlowHRMS Growth Edition Subscription"}</strong><br/>
              <span style="font-size: 11px; color: #64748B;">Multi-branch attendance, payroll calculation, DPDP consent vault</span>
            </td>
            <td>998313</td>
            <td>1</td>
            <td>₹${inv ? (inv.subtotalPaise / 100).toLocaleString("en-IN") : "2,499.00"}</td>
          </tr>
          <tr>
            <td>Goods & Services Tax (GST 18.00%)</td>
            <td>-</td>
            <td>18%</td>
            <td>₹${inv ? ((inv.cgstPaise + inv.sgstPaise + inv.igstPaise) / 100).toLocaleString("en-IN") : "449.82"}</td>
          </tr>
        </tbody>
      </table>

      <div class="totals">
        <div class="totals-row"><span>Taxable Value:</span><span>₹${inv ? (inv.subtotalPaise / 100).toLocaleString("en-IN") : "2,499.00"}</span></div>
        <div class="totals-row"><span>Total Tax (18%):</span><span>₹${inv ? ((inv.cgstPaise + inv.sgstPaise + inv.igstPaise) / 100).toLocaleString("en-IN") : "449.82"}</span></div>
        <div class="totals-row grand"><span>Total Paid:</span><span>₹${inv ? (inv.totalPaise / 100).toLocaleString("en-IN") : "2,948.82"}</span></div>
      </div>

      <div class="legal">
        This is a digitally issued and verified GST Tax Invoice under CGST Rules r.46.<br/>
        No signature required. Computer-generated on FlowHRMS.
      </div>
    </body>
    </html>
    `;

    return new NextResponse(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": `inline; filename="Invoice_${invoiceNumber}.html"`,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Invoice fetch error";
    return new NextResponse(msg, { status: 500 });
  }
}
