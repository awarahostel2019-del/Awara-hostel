# Booking confirmation and receipt email

The booking API sends a confirmation email with the branded PDF receipt after PayPal verifies a website payment. For a staff-recorded payment, it sends the guest a receipt; the email correctly says when a booking still needs staff confirmation. The payment page also offers PDF download and printing after a successful online payment.

Set these as Production environment variables in Vercel, then redeploy:

- `BOOKING_SMTP_USER`: the full mailbox address, normally `info@awarahostels.com`
- `BOOKING_SMTP_PASS`: that mailbox's password; enter it directly in Vercel, never in chat or source code
- `BOOKING_SMTP_HOST`: the outgoing server shown in the mailbox's “Connect apps & devices” settings
- `BOOKING_SMTP_PORT`: `465` for SSL or `587` for STARTTLS
- `BOOKING_EMAIL_FROM`: `Awara Hostels & Dormitory <info@awarahostels.com>`
- `BOOKING_EMAIL_REPLY_TO`: `info@awarahostels.com`

The defaults are Hostinger Email SMTP (`smtp.hostinger.com`, port `465`, SSL). If this mailbox is hosted by Titan instead, use the exact SMTP host and port shown in that mailbox's setup instructions. The From address should match the authenticated SMTP mailbox.

Do not run a live guest payment to test email. Use a controlled test mailbox only after confirming the email credentials and provider setup.