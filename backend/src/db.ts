// TENANT-MERGE: becomes the tenant-scoped fail-closed Prisma client
// (query extension that auto-injects tenantId from AsyncLocalStorage).
// For now this is a plain re-export so worker code can import `db` today and
// get auto-scoping for free once the real client lands.
export { prisma as db } from './prisma';
