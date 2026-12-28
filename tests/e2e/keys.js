// Prints .env.local for the test app: anon + service-role keys signed with the test JWT secret.
const crypto = require("crypto");
const SECRET = process.env.JWT_SECRET || "test-secret-test-secret-test-secret-123";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (p) => { const h = b64({ alg: "HS256", typ: "JWT" }), b = b64(p); return `${h}.${b}.${crypto.createHmac("sha256", SECRET).update(`${h}.${b}`).digest("base64url")}`; };
const exp = Math.floor(Date.now() / 1000) + 10 * 365 * 86400;
const gw = process.env.GATEWAY_PORT || 54321;
console.log(`NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:${gw}
NEXT_PUBLIC_SUPABASE_ANON_KEY=${jwt({ role: "anon", iss: "test", exp })}
SUPABASE_SERVICE_ROLE_KEY=${jwt({ role: "service_role", iss: "test", exp })}
CRON_SECRET=testsecret
PLATFORM_DOMAIN=${process.env.PLATFORM_DOMAIN || "test.local"}
TENANT_CACHE_SECONDS=1
PLATFORM_HOST=admin.test.local
PLATFORM_SUPER_ADMINS=boss@platform.test
PLATFORM_REQUIRE_MFA=false
ANTHROPIC_API_KEY=sk-ant-test
AI_API_BASE=http://127.0.0.1:${gw}/anthropic
BILLING_PAYMENT_PROVIDER=stripe
BILLING_STRIPE_SECRET_KEY=sk_test_standin
BILLING_STRIPE_API_BASE=http://127.0.0.1:${gw}/stripe/v1`);
