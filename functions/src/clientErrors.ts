import { createHash } from 'node:crypto';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { CLIENT_ERROR_MAX_BYTES, isClientErrorReport, type ClientErrorReport } from './clientErrorContract';

const DAY_MS = 86_400_000;
const USER_LIMIT = 30;
const GLOBAL_LIMIT = 200;
const REPORT_TYPE = 'type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent';
const text: Record<ClientErrorReport['code'], string> = {
    render_crash: 'A screen failed to render.',
    uncaught_error: 'The browser encountered an uncaught error.',
    unhandled_rejection: 'An asynchronous operation failed without a handler.',
    rejection_not_error: 'An asynchronous operation rejected without an Error.',
    chunk_load_failed: 'A page\'s code file failed to load.',
    network_failed: 'A network request failed.',
    firebase_permission_denied: 'Firebase refused an operation.',
    firebase_unavailable: 'Firebase was unavailable.',
    firebase_other: 'A Firebase operation failed.',
};

let dailyLimit = { day: '', global: false, users: new Set<string>() };

export const clientErrorClock = { now: () => Date.now() };

type Reservation =
    | { accepted: false; limit: 'global' | 'user' | 'past' }
    | { accepted: true; reachedGlobalCap: boolean };

export const reportClientError = onCall(
    { region: 'us-west3', enforceAppCheck: true, maxInstances: 1, timeoutSeconds: 10 },
    async request => {
        const uid = request.auth?.uid;
        if (!uid) throw new HttpsError('unauthenticated', 'You must be signed in.');
        if (!request.rawRequest.rawBody || request.rawRequest.rawBody.byteLength > CLIENT_ERROR_MAX_BYTES) {
            throw new HttpsError('invalid-argument', 'Invalid client error report.');
        }
        if (process.env.CLIENT_ERROR_REPORTS_ENABLED !== 'true') return { accepted: false };
        const report: unknown = request.data;
        if (!isClientErrorReport(report, process.env.FUNCTIONS_EMULATOR === 'true')) {
            throw new HttpsError('invalid-argument', 'Invalid client error report.');
        }

        try {
            const now = clientErrorClock.now();
            const day = new Date(now).toISOString().slice(0, 10);
            const userKey = createHash('sha256').update(`pp-client-errors:${uid}`).digest('hex');
            if (dailyLimit.day !== day) dailyLimit = { day, global: false, users: new Set<string>() };
            const limits = dailyLimit;
            if (limits.global || limits.users.has(userKey)) return { accepted: false };

            const db = admin.firestore();
            const user = db.doc(`_clientErrorLimits/${userKey}`);
            const global = db.doc('_clientErrorBudget/global');
            const reservation = await db.runTransaction<Reservation>(async transaction => {
                const [userSnapshot, globalSnapshot] = await transaction.getAll(user, global);
                const userState = userSnapshot.data();
                const globalState = globalSnapshot.data();
                // A transaction retried across midnight cannot replace a newer UTC day.
                if (userState?.day > day || globalState?.day > day) return { accepted: false, limit: 'past' };
                const userCount = userState?.day === day ? userState.count : 0;
                const globalCount = globalState?.day === day ? globalState.count : 0;
                if (globalCount >= GLOBAL_LIMIT) return { accepted: false, limit: 'global' };
                if (userCount >= USER_LIMIT) return { accepted: false, limit: 'user' };
                transaction.set(user, { day, count: userCount + 1, expireAt: new Date(now + 2 * DAY_MS) });
                transaction.set(global, { day, count: globalCount + 1 });
                return { accepted: true, reachedGlobalCap: globalCount + 1 === GLOBAL_LIMIT };
            });

            if (!reservation.accepted) {
                if (reservation.limit === 'global') limits.global = true;
                if (reservation.limit === 'user') limits.users.add(userKey);
                return { accepted: false };
            }

            const reachedCap = reservation.reachedGlobalCap;
            if (reachedCap) limits.global = true;
            logger.write({
                severity: 'ERROR',
                kind: 'client_error_report',
                '@type': REPORT_TYPE,
                serviceContext: { service: 'web-client', version: report.version },
                message: [
                    `${report.name}: ${text[report.code]} (${report.source})`,
                    ...report.frames.map(frame => `    at /${frame.file}:${frame.line}:${frame.col}`),
                ].join('\n'),
                context: {
                    httpRequest: { url: report.route },
                    ...(report.frames.length === 0 && {
                        reportLocation: { filePath: 'web-client', lineNumber: 1, functionName: report.code },
                    }),
                },
            });
            if (reachedCap) {
                logger.write({ severity: 'ERROR', kind: 'client_error_cap', message: 'Client error reporting reached its daily cap.' });
            }
            return { accepted: true };
        } catch {
            try {
                logger.write({ severity: 'ERROR', kind: 'client_error_internal', message: 'Client error reporting failed.' });
            } catch {
                // Keep the callable failure fixed even if the logging sink itself fails.
            }
            throw new HttpsError('internal', 'Could not record the client error.');
        }
    },
);
