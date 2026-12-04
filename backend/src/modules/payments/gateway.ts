import { env } from '../../config/env.ts';

type RazorpayLinkInput = {
  amountMinor: bigint;
  callbackUrl: string;
  customer: { name: string; email: string; contact?: string };
  description: string;
  expiresAt: Date;
  orderId: string;
  referenceId: string;
};

export async function createRazorpayPaymentLink(input: RazorpayLinkInput): Promise<{ id: string; shortUrl: string }> {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET || !env.RAZORPAY_WEBHOOK_SECRET) throw new Error('Razorpay is not configured.');
  const authorization = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const response = await fetch('https://api.razorpay.com/v1/payment_links', {
    method: 'POST',
    headers: { Authorization: `Basic ${authorization}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: Number(input.amountMinor), currency: 'INR', accept_partial: false, reference_id: input.referenceId,
      description: input.description, customer: input.customer, expire_by: Math.floor(input.expiresAt.getTime() / 1000),
      notify: { sms: false, email: false }, reminder_enable: false, callback_url: input.callbackUrl, callback_method: 'get',
      notes: { enrollment_order_id: input.orderId },
    }),
    signal: AbortSignal.timeout(12_000),
  });
  const result = await response.json() as { id?: string; short_url?: string; error?: { description?: string } };
  if (!response.ok || !result.id || !result.short_url) throw new Error(result.error?.description || 'Razorpay could not create the payment link.');
  return { id: result.id, shortUrl: result.short_url };
}

export function paymentReturnUrl(orderId: string): string {
  const url = new URL('/', env.FRONTEND_ORIGIN);
  url.searchParams.set('payment_order', orderId);
  return url.toString();
}
