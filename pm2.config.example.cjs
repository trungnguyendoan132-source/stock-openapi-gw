// Cấu hình pm2 mẫu — copy thành pm2.config.cjs rồi điền giá trị thật.
// Bí mật (email token, turnstile secret) CHỈ nằm trong file này trên server — không commit, chmod 600.
//   cp pm2.config.example.cjs pm2.config.cjs && chmod 600 pm2.config.cjs
module.exports = {
  apps: [{
    name: 'stock-openapi-gw',
    script: 'dist/server.js',
    // users.json và orders.jsonl nằm trong DATA_DIR — backup thư mục này
    env: {
      // ── Bắt buộc ──
      // Địa chỉ công khai https:// của relay (agent gửi combined key tới đây)
      PUBLIC_ORIGIN: 'https://gw.example.com',
      // IP công cộng của server (dùng khi không qua Cloudflare — relay chống brute-force theo IP)
      SERVER_IP: '',
      // ── Mạng ──
      HOST: '127.0.0.1',
      PORT: '8787',
      DATA_DIR: './data',
      // ── DNSE OpenAPI (bỏ trống = địa chỉ chính thức) ──
      // DNSE_REST: 'https://openapi.dnse.com.vn',
      // DNSE_API_VERSION: '2026-07-23',
      // ── Quản trị: Cloudflare Access bảo vệ /admin (email operator được phép vào) ──
      ACCESS_TEAM_DOMAIN: '',
      ACCESS_AUD: '',
      ADMIN_EMAILS: '',
      // ── Gửi email (Cloudflare Email Sending) — đủ cả ba mới bật; thiếu thì operator tự chuyển link ──
      EMAIL_ACCOUNT_ID: '',
      EMAIL_API_TOKEN: '',
      EMAIL_FROM: '',
      // Email liên hệ operator hiển thị trong thư/trang — bắt buộc để mở đăng ký công khai
      OPERATOR_CONTACT: '',
      // ── Cloudflare Turnstile chống bot cho form đăng ký công khai — đủ cả hai mới bật ──
      TURNSTILE_SITE_KEY: '',
      TURNSTILE_SECRET_KEY: '',
      // ── Ngân sách email (mặc định như dưới — chỉ đặt khi muốn đổi) ──
      // MAIL_DAILY_CONFIRM: '50',
      // MAIL_DAILY_RECOVER: '20',
      // MAIL_DAILY_ADMIN: '30',
      // MAIL_MONTHLY: '2700',
    },
  }],
};
