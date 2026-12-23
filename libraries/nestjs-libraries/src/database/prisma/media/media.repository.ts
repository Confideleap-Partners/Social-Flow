import {
  PrismaRepository,
  PrismaService,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { Injectable } from '@nestjs/common';
import { SaveMediaInformationDto } from '@gitroom/nestjs-libraries/dtos/media/save.media.information.dto';
import {
  R2UploadRequest,
  UploadRequestConflict,
} from '@gitroom/nestjs-libraries/upload/r2.upload.request';

const PUBLIC_MEDIA_FIELDS = {
  id: true,
  name: true,
  originalName: true,
  path: true,
  thumbnail: true,
  alt: true,
} as const;

@Injectable()
export class MediaRepository {
  constructor(
    private _media: PrismaRepository<'media'>,
    private prisma: PrismaService
  ) {}

  async saveR2UploadRequest(organizationId: string, request: R2UploadRequest) {
    const { id, digest, name, path } = request;
    await this.prisma.mediaUploadRequest.createMany({
      data: { id, organizationId, digest, name, path },
      skipDuplicates: true,
    });
    const receipt = await this.prisma.mediaUploadRequest.findUniqueOrThrow({
      where: { id },
    });
    if (
      receipt.organizationId !== organizationId ||
      receipt.digest !== digest ||
      receipt.name !== name ||
      receipt.path !== path
    ) {
      throw new UploadRequestConflict();
    }

    const mediaForRequest = {
      where: { id, organizationId, deletedAt: null },
      select: PUBLIC_MEDIA_FIELDS,
    };
    if (!receipt.completedAt) {
      await request.store();
      return this.prisma.$transaction(async (tx) => {
        await tx.media.createMany({
          data: { id, organizationId, name, path },
          skipDuplicates: true,
        });
        const media = await tx.media.findUnique(mediaForRequest);
        if (!media) throw new UploadRequestConflict();
        await tx.mediaUploadRequest.updateMany({
          where: { id, completedAt: null },
          data: { completedAt: new Date() },
        });
        return media;
      });
    }
    const media = await this.prisma.media.findUnique(mediaForRequest);
    if (!media) throw new UploadRequestConflict();
    return media;
  }

  saveFile(org: string, fileName: string, filePath: string, originalName?: string) {
    return this._media.model.media.create({
      data: {
        organization: {
          connect: {
            id: org,
          },
        },
        name: fileName,
        path: filePath,
        originalName: originalName || null,
      },
      select: PUBLIC_MEDIA_FIELDS,
    });
  }

  getMediaById(id: string) {
    return this._media.model.media.findUnique({
      where: {
        id,
      },
    });
  }

  getMediaByIds(org: string, ids: string[]) {
    return this._media.model.media.findMany({
      where: {
        id: { in: ids },
        organizationId: org,
        deletedAt: null,
      },
      select: { id: true, path: true },
    });
  }

  deleteMedia(org: string, id: string) {
    return this._media.model.media.update({
      where: {
        id,
        organizationId: org,
      },
      data: {
        deletedAt: new Date(),
      },
    });
  }

  saveMediaInformation(org: string, data: SaveMediaInformationDto) {
    return this._media.model.media.update({
      where: {
        id: data.id,
        organizationId: org,
      },
      data: {
        alt: data.alt,
        thumbnail: data.thumbnail,
        thumbnailTimestamp: data.thumbnailTimestamp,
      },
      select: {
        id: true,
        name: true,
        originalName: true,
        alt: true,
        thumbnail: true,
        path: true,
        thumbnailTimestamp: true,
      },
    });
  }

  async getMedia(org: string, page: number, search?: string) {
    const pageNum = (page || 1) - 1;
    const trimmedSearch = search?.trim();
    const searchFilter = trimmedSearch
      ? {
          originalName: {
            contains: trimmedSearch,
            mode: 'insensitive' as const,
          },
        }
      : {};
    const query = {
      where: {
        organization: {
          id: org,
        },
        deletedAt: null,
        ...searchFilter,
      },
    };
    const pages = Math.ceil((await this._media.model.media.count(query)) / 18);
    const results = await this._media.model.media.findMany({
      where: {
        organizationId: org,
        deletedAt: null,
        ...searchFilter,
      },
      orderBy: {
        createdAt: 'desc',
      },
      select: {
        id: true,
        name: true,
        originalName: true,
        path: true,
        thumbnail: true,
        alt: true,
        thumbnailTimestamp: true,
      },
      skip: pageNum * 18,
      take: 18,
    });

    return {
      pages,
      results,
    };
  }
}
