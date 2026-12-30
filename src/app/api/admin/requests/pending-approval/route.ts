/**
 * Component: Admin Pending Approval Requests API
 * Documentation: documentation/admin-features/request-approval.md
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireAdmin, AuthenticatedRequest } from '@/lib/middleware/auth';
import { prisma } from '@/lib/db';
import { RMABLogger } from '@/lib/utils/logger';
import { hidePlacementRecord } from '@/lib/services/request-detail-query';
import { getConfigService } from '@/lib/services/config.service';
import { approvalTarget, awaitsShelfChoice } from '@/lib/services/request-approval-shelf';

const logger = RMABLogger.create('API.Admin.Requests.PendingApproval');

/**
 * GET /api/admin/requests/pending-approval
 * Get all requests with status 'awaiting_approval'; `needsShelf` marks one whose library has to be
 * chosen, `targetShelfId` names the library the others go to
 */
export async function GET(request: NextRequest) {
  return requireAuth(request, async (req: AuthenticatedRequest) => {
    return requireAdmin(req, async () => {
      try {
        const requests = await prisma.request.findMany({
          where: {
            status: 'awaiting_approval',
            deletedAt: null,
          },
          include: {
            audiobook: true,
            user: {
              select: {
                id: true,
                plexUsername: true,
                avatarUrl: true,
              },
            },
          },
          omit: { accessRequest: false }, // #624: sent only when true (hidePlacementRecord)
          orderBy: { createdAt: 'desc' },
        });

        const shelves = await getConfigService().getShelves();
        return NextResponse.json({
          success: true,
          requests: requests.map((r) => {
            const targetShelfId = approvalTarget(r, shelves);
            return {
              ...hidePlacementRecord(r),
              ...(awaitsShelfChoice(r, shelves) && { needsShelf: true }),
              ...(targetShelfId && { targetShelfId }),
            };
          }),
          count: requests.length,
        });
      } catch (error) {
        logger.error('Failed to fetch pending approval requests', {
          error: error instanceof Error ? error.message : String(error)
        });
        return NextResponse.json(
          {
            error: 'FetchError',
            message: 'Failed to fetch pending approval requests',
          },
          { status: 500 }
        );
      }
    });
  });
}
