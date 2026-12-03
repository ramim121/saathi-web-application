-- 022_notification_copy_v2.sql
--
-- SMS and push copy in `notification_templates`, reviewed 3 Dec 2026 (owner:
-- "check the notifications and email templates, you may improve contents or
-- tone"). Emails are rendered from src/notifications/templates.ts and changed
-- there.
--
-- WHAT CHANGED, AND WHY
--   - Out of date: the NID messages said NID verification is mandatory before
--     booking (it has not been since 13 Nov 2026), and several pointed to "My
--     Investments", which the app now calls Portfolio.
--   - Wrong: the cancellation push always blamed a missing proof of payment.
--   - Grammar and tone: "Your NID verification is failed. Please go-over in
--     the app", stray spaces, Random Capitals, "Dear <blank>," when an account
--     has no name yet. Now short, plain and friendly, with the one thing to do.
--   - SMS cost: the maturity SMS used an em dash, which forces the whole SMS
--     into Unicode (70 characters a part instead of 160, so 3 paid parts).
--     Every SMS below is plain GSM text and fits one part with usual values
--     (an NID rejection reason in Bangla is the one exception).
--   - Every SMS starts with "Shathi:" so it is clear who it is from.
--   - The NID rejection now says the reason the admin wrote (migration 016).
--
-- NOT CHANGED: the reinvestment and payment-deadline messages (rewritten
-- 29 Nov to 3 Dec) and every `${data.x}` name the code passes.
--
-- The `${...}` parts are evaluated by generateNotificationBody (a template
-- literal), so a missing value is handled inside the expression.
--
-- SAFE TO RE-RUN: plain UPDATEs to fixed text.
--
-- APPLY
--   node db/migrate.mjs db/migrations/022_notification_copy_v2.sql --dry-run
--   node db/migrate.mjs db/migrations/022_notification_copy_v2.sql
--
-- NOTE: the runner splits on semicolons, so no text below contains one, and
-- no copy uses an apostrophe.

START TRANSACTION;

UPDATE `notification_templates` SET
    `sms_template` = 'Shathi: welcome${data.fullName ? ", " + String(data.fullName).trim().split(" ")[0] : ""}! Your account is ready. Open the app to see the projects open for investment.',
    `push_notification_title` = 'Welcome to Shathi',
    `push_notification_template` = 'Your account is ready. Take a look at the projects open for investment.'
WHERE `notification_name` = 'signup_completion';

UPDATE `notification_templates` SET
    `sms_template` = 'Shathi: your email address is verified. You can now sign in with your email or your phone number.',
    `push_notification_title` = 'Email verified',
    `push_notification_template` = 'You can now sign in with your email or your phone number.'
WHERE `notification_name` = 'email_verified_manual';

UPDATE `notification_templates` SET
    `sms_template` = 'Shathi: your phone number is verified. You can sign in any time with a code sent by SMS.',
    `push_notification_title` = 'Phone number verified',
    `push_notification_template` = 'You can sign in any time with a code sent by SMS.'
WHERE `notification_name` = 'phone_verified_manual';

UPDATE `notification_templates` SET
    `sms_template` = 'Shathi: your NID is verified. Thank you, you will not need to do this again.',
    `push_notification_title` = 'NID verified',
    `push_notification_template` = 'Thank you. You will not need to do this again.'
WHERE `notification_name` = 'nid_verified';

UPDATE `notification_templates` SET
    `sms_template` = 'Shathi: we could not verify your NID${data.nidRejectionReason ? " (" + String(data.nidRejectionReason).trim().slice(0, 60) + ")" : ""}. Please upload clear photos of both sides in the app, under Profile.',
    `push_notification_title` = 'Please upload your NID again',
    `push_notification_template` = 'We could not verify your NID${data.nidRejectionReason ? ": " + String(data.nidRejectionReason).trim().slice(0, 80) : ""}. Upload clear photos of both sides in the app.'
WHERE `notification_name` = 'nid_verification_failed';

UPDATE `notification_templates` SET
    `sms_template` = 'Shathi: booking ${data.bookingId} is placed. Please pay and upload the receipt ${data.dueText ? "by " + data.dueText : "within 5 days"} in the app, under Portfolio.',
    `push_notification_title` = 'Booking ${data.bookingId} placed',
    `push_notification_template` = 'Please pay and upload the receipt ${data.dueText ? "by " + data.dueText : "within 5 days"}. You will find it under Portfolio.'
WHERE `notification_name` = 'booking_placed';

UPDATE `notification_templates` SET
    `sms_template` = 'Shathi: payment received. Booking ${data.bookingId} is now active. You can follow it in the app under Portfolio.',
    `push_notification_title` = 'Booking ${data.bookingId} is active',
    `push_notification_template` = 'Payment received. Your investment is working: follow it under Portfolio.'
WHERE `notification_name` = 'booking_active';

UPDATE `notification_templates` SET
    `sms_template` = 'Shathi: booking ${data.bookingId} has been cancelled and its units released. Questions? Write to info@digigramventures.com',
    `email_subject` = 'Booking ${data.bookingId} has been cancelled',
    `push_notification_title` = 'Booking ${data.bookingId} cancelled',
    `push_notification_template` = 'The booking has been cancelled and its units released.'
WHERE `notification_name` = 'booking_cancelled';

UPDATE `notification_templates` SET
    `sms_template` = 'Shathi: your investment in ${data.projectName} matures in about 2 weeks. Please check your bank details in the app.',
    `push_notification_title` = 'Maturing in about 2 weeks',
    `push_notification_template` = '${data.projectName}: please check your bank details in the app, so your payout goes to the right account.'
WHERE `notification_name` = 'project_maturity_2_weeks';

UPDATE `notification_templates` SET
    `sms_template` = 'Shathi: ${data.projectName} matures on ${data.maturityDate}. Open the app to choose: get paid, or reinvest.',
    `push_notification_title` = 'Matures on ${data.maturityDate}',
    `push_notification_template` = '${data.projectName}: choose in the app whether to get paid or reinvest.'
WHERE `notification_name` = 'project_maturity_1_week';

COMMIT;
