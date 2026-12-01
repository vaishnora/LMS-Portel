import type { Prisma } from '../../generated/prisma/client.ts';

type NotificationInput = { userId: string; kind: string; title: string; body: string; href?: string | null; dedupeKey?: string };

export async function createNotification(transaction: Prisma.TransactionClient, input: NotificationInput): Promise<void> {
  await transaction.notification.create({ data: input });
}

export async function createNotifications(transaction: Prisma.TransactionClient, inputs: NotificationInput[]): Promise<void> {
  if (!inputs.length) return;
  await transaction.notification.createMany({ data: inputs, skipDuplicates: true });
}
