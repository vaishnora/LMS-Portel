import { z } from 'zod';

const optionalText = z.preprocess((value) => typeof value === 'string' && value.trim() === '' ? undefined : value, z.string().trim().min(1).optional());
const optionalSecret = z.preprocess((value) => typeof value === 'string' && value.trim() === '' ? undefined : value, z.string().trim().min(1).optional());
const optionalPrice = z.preprocess((value) => typeof value === 'string' && value.trim() === '' ? undefined : value, z.coerce.number().finite().min(0).max(100_000).optional());

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().url().startsWith('postgres'),
  FRONTEND_ORIGIN: z.string().url().default('http://127.0.0.1:5173'),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  ADMIN_LOGIN_EMAIL: z.preprocess((value) => typeof value === 'string' && value.trim() === '' ? undefined : value, z.string().trim().email().max(254).optional()),
  ADMIN_LOGIN_PASSWORD: z.preprocess((value) => typeof value === 'string' && value === '' ? undefined : value, z.string().min(12).max(128).optional()),
  RAZORPAY_KEY_ID: optionalSecret,
  RAZORPAY_KEY_SECRET: optionalSecret,
  RAZORPAY_WEBHOOK_SECRET: optionalSecret,
  GEMINI_API_KEY: z.string().optional(),
  SEB_KEYS_ENCRYPTION_KEY: z.preprocess((value) => typeof value === 'string' && value.trim() === '' ? undefined : value, z.string().regex(/^[A-Za-z0-9+/]{43}=$/).optional()),
  GEMINI_TUTOR_MODEL: z.string().trim().min(3).max(100).default('gemini-3.8-flash'),
  GEMINI_INPUT_PRICE_USD_PER_MILLION: optionalPrice,
  GEMINI_OUTPUT_PRICE_USD_PER_MILLION: optionalPrice,
  COURSE_STORAGE_MODE: z.enum(['local', 's3']).default('local'),
  OBJECT_STORAGE_ENDPOINT: z.preprocess((value) => typeof value === 'string' && value.trim() === '' ? undefined : value, z.string().url().optional()),
  OBJECT_STORAGE_REGION: z.string().trim().optional().transform((value) => value || 'auto'),
  OBJECT_STORAGE_BUCKET: optionalText,
  OBJECT_STORAGE_ACCESS_KEY_ID: optionalText,
  OBJECT_STORAGE_SECRET_ACCESS_KEY: optionalText,
}).superRefine((config, context) => {
  if (Boolean(config.ADMIN_LOGIN_EMAIL) !== Boolean(config.ADMIN_LOGIN_PASSWORD)) {
    context.addIssue({ code: 'custom', path: ['ADMIN_LOGIN_EMAIL', 'ADMIN_LOGIN_PASSWORD'], message: 'Set both Admin login email and password, or leave both empty.' });
  }
  const razorpaySecrets = [config.RAZORPAY_KEY_ID, config.RAZORPAY_KEY_SECRET, config.RAZORPAY_WEBHOOK_SECRET];
  const razorpayConfigured = razorpaySecrets.every(Boolean);
  if (razorpaySecrets.some(Boolean) && !razorpayConfigured) {
    context.addIssue({ code: 'custom', path: ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'], message: 'Configure the Razorpay Key ID, Key Secret, and Webhook Secret together.' });
  }
  if (config.NODE_ENV === 'production' && !razorpayConfigured) {
    context.addIssue({ code: 'custom', path: ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'], message: 'Production requires Razorpay live API keys and a webhook secret.' });
  }
  if (config.NODE_ENV === 'production' && config.RAZORPAY_KEY_ID && !config.RAZORPAY_KEY_ID.startsWith('rzp_live_')) {
    context.addIssue({ code: 'custom', path: ['RAZORPAY_KEY_ID'], message: 'Production must use a Razorpay live-mode Key ID (rzp_live_…). Test keys cannot accept real payments.' });
  }
  if (config.NODE_ENV === 'production' && config.COURSE_STORAGE_MODE !== 's3') {
    context.addIssue({ code: 'custom', path: ['COURSE_STORAGE_MODE'], message: 'Production requires shared S3-compatible course storage.' });
  }
  if (config.COURSE_STORAGE_MODE === 's3') {
    for (const key of ['OBJECT_STORAGE_ENDPOINT', 'OBJECT_STORAGE_BUCKET', 'OBJECT_STORAGE_ACCESS_KEY_ID', 'OBJECT_STORAGE_SECRET_ACCESS_KEY'] as const) {
      if (!config[key]) context.addIssue({ code: 'custom', path: [key], message: 'Required when COURSE_STORAGE_MODE=s3.' });
    }
    if (config.NODE_ENV === 'production' && config.OBJECT_STORAGE_ENDPOINT && !config.OBJECT_STORAGE_ENDPOINT.startsWith('https://')) {
      context.addIssue({ code: 'custom', path: ['OBJECT_STORAGE_ENDPOINT'], message: 'Production object storage endpoints must use HTTPS.' });
    }
  }
});

const parsed = environmentSchema.safeParse(process.env);
if (!parsed.success) {
  const missing = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
  throw new Error(`Invalid backend environment configuration: ${missing}`);
}

export const env = parsed.data;
export const isProduction = env.NODE_ENV === 'production';
