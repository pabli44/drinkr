import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    product: { findMany: vi.fn() },
    order: { findUnique: vi.fn(), findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

import { prisma } from "@/lib/db";
import {
  InsufficientStockError,
  cancelReservation,
  createWhatsAppReservation,
  expirePendingOrders,
} from "@/lib/order";

type Tx = {
  product: { update: Mock; updateMany: Mock };
  order: { create: Mock; update: Mock; updateMany: Mock };
};

type PrismaMock = {
  product: { findMany: Mock };
  order: { findUnique: Mock; findMany: Mock };
  $transaction: Mock;
};

const tx: Tx = {
  product: { update: vi.fn(), updateMany: vi.fn() },
  order: { create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
};

const db = prisma as unknown as PrismaMock;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  db.$transaction.mockImplementation(async (callback: (client: Tx) => unknown) =>
    callback(tx)
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createWhatsAppReservation", () => {
  it("creates a pending reservation and decrements stock when stock is sufficient", async () => {
    const product = { id: "beer-1", promoPrice: 8.5 };
    const createdOrder = {
      id: "order-1",
      status: "PENDING_WHATSAPP",
      items: [{ productId: "beer-1", quantity: 2, priceAtReservation: 8.5, product }],
    };

    db.product.findMany.mockResolvedValue([product]);
    tx.product.updateMany.mockResolvedValue({ count: 1 });
    tx.order.create.mockResolvedValue(createdOrder);

    const result = await createWhatsAppReservation(
      [{ productId: "beer-1", quantity: 2 }],
      { reservationMinutes: 30 }
    );

    expect(db.product.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["beer-1"] } },
    });
    expect(tx.product.updateMany).toHaveBeenCalledWith({
      where: { id: "beer-1", stock: { gte: 2 } },
      data: { stock: { decrement: 2 } },
    });
    expect(tx.order.create).toHaveBeenCalledTimes(1);

    const { data } = tx.order.create.mock.calls[0][0];
    expect(data.status).toBe("PENDING_WHATSAPP");
    expect(data.expiresAt).toEqual(new Date("2026-01-01T00:30:00.000Z"));
    expect(data.token).toMatch(/^[A-Za-z0-9]{24}$/);
    expect(data.items.create).toEqual([
      { productId: "beer-1", quantity: 2, priceAtReservation: 8.5 },
    ]);
    expect(result).toBe(createdOrder);
  });

  it("throws InsufficientStockError when the stock update matches no row", async () => {
    db.product.findMany.mockResolvedValue([{ id: "beer-1", promoPrice: 8.5 }]);
    tx.product.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      createWhatsAppReservation([{ productId: "beer-1", quantity: 5 }])
    ).rejects.toMatchObject({
      name: "InsufficientStockError",
      productId: "beer-1",
    });
    expect(tx.order.create).not.toHaveBeenCalled();
  });

  it("throws InsufficientStockError when a product does not exist", async () => {
    db.product.findMany.mockResolvedValue([]);

    await expect(
      createWhatsAppReservation([{ productId: "missing", quantity: 1 }])
    ).rejects.toBeInstanceOf(InsufficientStockError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe("cancelReservation", () => {
  it("restores stock and marks a pending order as CANCELLED", async () => {
    const cancelledOrder = {
      id: "order-1",
      status: "CANCELLED",
      items: [{ productId: "beer-1", quantity: 2, product: { id: "beer-1" } }],
    };

    db.order.findUnique.mockResolvedValue({
      id: "order-1",
      status: "PENDING_WHATSAPP",
      items: [{ productId: "beer-1", quantity: 2 }],
    });
    tx.product.update.mockResolvedValue({});
    tx.order.update.mockResolvedValue(cancelledOrder);

    const result = await cancelReservation("token-123");

    expect(db.order.findUnique).toHaveBeenCalledWith({
      where: { token: "token-123" },
      include: { items: true },
    });
    expect(tx.product.update).toHaveBeenCalledWith({
      where: { id: "beer-1" },
      data: { stock: { increment: 2 } },
    });
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: "order-1" },
      data: { status: "CANCELLED" },
      include: { items: { include: { product: true } } },
    });
    expect(result).toBe(cancelledOrder);
  });
});

describe("expirePendingOrders", () => {
  const now = new Date("2026-01-01T01:00:00.000Z");
  const expiredOrder = {
    id: "order-1",
    status: "PENDING_WHATSAPP",
    expiresAt: new Date("2026-01-01T00:30:00.000Z"),
    items: [{ productId: "beer-1", quantity: 3 }],
  };

  it("expires pending orders and restores stock", async () => {
    db.order.findMany.mockResolvedValue([expiredOrder]);
    tx.order.updateMany.mockResolvedValue({ count: 1 });
    tx.product.update.mockResolvedValue({});

    const result = await expirePendingOrders(now);

    expect(db.order.findMany).toHaveBeenCalledWith({
      where: { status: "PENDING_WHATSAPP", expiresAt: { lt: now } },
      include: { items: true },
    });
    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: {
        id: "order-1",
        status: "PENDING_WHATSAPP",
        expiresAt: { lt: now },
      },
      data: { status: "EXPIRED" },
    });
    expect(tx.product.update).toHaveBeenCalledWith({
      where: { id: "beer-1" },
      data: { stock: { increment: 3 } },
    });
    expect(result).toBe(1);
  });

  it("does not restore stock when another caller already transitioned the order", async () => {
    db.order.findMany.mockResolvedValue([expiredOrder]);
    tx.order.updateMany.mockResolvedValue({ count: 0 });

    await expirePendingOrders(now);

    expect(tx.product.update).not.toHaveBeenCalled();
  });

  it("returns 0 on a second run with no pending orders", async () => {
    db.order.findMany
      .mockResolvedValueOnce([expiredOrder])
      .mockResolvedValueOnce([]);
    tx.order.updateMany.mockResolvedValue({ count: 1 });
    tx.product.update.mockResolvedValue({});

    expect(await expirePendingOrders(now)).toBe(1);
    expect(await expirePendingOrders(now)).toBe(0);

    expect(tx.order.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.product.update).toHaveBeenCalledTimes(1);
  });
});
