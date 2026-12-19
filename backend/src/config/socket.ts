import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import type { AuthPayload } from '../core/middleware/auth';
import { logger } from '../core/utils/logger';
import { prisma, Prisma } from '../lib/prisma';
import { getRedisPublisher, getRedisSubscriber, isRedisAvailable } from './redis';
import env from './environment';

let io: Server;

export const initializeSocketIO = (httpServer: HttpServer): Server => {
  io = new Server(httpServer, {
    cors: {
      origin: env.FRONTEND_URL,
      methods: ['GET', 'POST'],
      credentials: true,
    },
    pingTimeout: 60000,
    pingInterval: 25000,
    transports: ['websocket', 'polling'],
  });

  // Middleware: authenticate socket connections.
  // Anonymous sockets are allowed (public inventory updates), but only a socket with a
  // valid access token gets a userId, and only that user's room is ever joined.
  io.use((socket: Socket, next) => {
    socket.data.userId = null;
    const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.split(' ')[1];
    if (!token) return next();

    try {
      const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as AuthPayload;
      socket.data.userId = String(decoded.userId);
    } catch {
      // Invalid or expired token: continue as anonymous (no user notifications)
      logger.debug(`Socket ${socket.id} sent an invalid token; connecting as anonymous`);
    }
    next();
  });

  io.on('connection', (socket: Socket) => {
    logger.info(`Socket connected: ${socket.id}`);

    if (socket.data.userId) {
      socket.join(`user:${socket.data.userId}`);
    }

    // Join room for property-specific inventory updates
    socket.on('join:property', (propertyId: string) => {
      socket.join(`property:${propertyId}`);
      logger.debug(`Socket ${socket.id} joined property:${propertyId}`);
    });

    socket.on('leave:property', (propertyId: string) => {
      socket.leave(`property:${propertyId}`);
      logger.debug(`Socket ${socket.id} left property:${propertyId}`);
    });

    // Join room for user-specific notifications: only your own, whatever id is sent
    socket.on('join:user', () => {
      if (!socket.data.userId) return;
      socket.join(`user:${socket.data.userId}`);
      logger.debug(`Socket ${socket.id} joined user:${socket.data.userId}`);
    });

    socket.on('disconnect', (reason) => {
      logger.info(`Socket disconnected: ${socket.id}, reason: ${reason}`);
    });

    socket.on('error', (error) => {
      logger.error({ err: error }, `Error publishing to ${socket.id}:`);
    });
  });

  // Subscribe to Redis channels for cross-instance communication (only if Redis available)
  if (isRedisAvailable()) {
    setupRedisSubscriptions();
  } else {
    logger.warn('Socket.IO: Redis pub/sub disabled (Redis unavailable)');
  }

  logger.info('Socket.IO server initialized');
  return io;
};

const setupRedisSubscriptions = (): void => {
  const subscriber = getRedisSubscriber();
  if (!subscriber) return;

  subscriber.subscribe(
    'inventory:update',
    'booking:update',
    'notification:push',
    (err, count) => {
      subscriber.on('error', (error) => {
        logger.error({ err: error }, 'Redis subscribe error:');
      });
      if (err) {
        return;
      }
      logger.info(`Subscribed to ${count} Redis channels`);
    }
  );

  subscriber.on('message', (channel: string, message: string) => {
    try {
      const data = JSON.parse(message);

      switch (channel) {
        case 'inventory:update':
          io.to(`property:${data.propertyId}`).emit('slot:updated', data);
          break;
        case 'booking:update':
          io.to(`user:${data.userId}`).emit('booking:updated', data);
          break;
        case 'notification:push':
          io.to(`user:${data.userId}`).emit('notification', data);
          break;
        default:
          logger.warn(`Unhandled Redis channel: ${channel}`);
      }
    } catch (error) {
      logger.error({ err: error }, `Failed to process message on channel ${channel}:`);
    }
  });
};

export const getIO = (): Server => {
  if (!io) {
    throw new Error('Socket.IO not initialized');
  }
  return io;
};

/** Tells clients viewing a property that a room type's availability changed (they refetch). */
export const broadcastInventoryUpdate = async (
  propertyId: string,
  roomTypeId: string,
  status: string,
  data?: Record<string, unknown>
): Promise<void> => {
  const payload = { propertyId, roomTypeId, status, ...data, timestamp: Date.now() };
  try {
    const publisher = getRedisPublisher();
    if (publisher) {
      await publisher.publish('inventory:update', JSON.stringify(payload));
    } else {
      io?.to(`property:${propertyId}`).emit('slot:updated', payload); // single-instance fallback
    }
  } catch (error) {
    logger.error({ err: error, propertyId }, 'Failed to broadcast inventory update');
  }
};

/**
 * Stores an in-app notification and pushes it to the user's open sockets. Never throws: a
 * notification failure must not fail the booking/payment action that triggered it.
 */
export const sendUserNotification = async (
  userId: string,
  notification: { type: string; title: string; message: string; data?: Record<string, unknown> }
): Promise<void> => {
  try {
    const stored = await prisma.notification.create({
      data: {
        userId,
        type: notification.type.slice(0, 50),
        title: notification.title.slice(0, 200),
        message: notification.message,
        data: notification.data ? (JSON.parse(JSON.stringify(notification.data)) as Prisma.InputJsonValue) : undefined,
      },
    });
    const payload = { id: stored.id, userId, ...notification, timestamp: stored.createdAt.getTime() };
    const publisher = getRedisPublisher();
    if (publisher) {
      await publisher.publish('notification:push', JSON.stringify(payload));
    } else {
      io?.to(`user:${userId}`).emit('notification', payload); // single-instance fallback
    }
  } catch (error) {
    logger.error({ err: error, userId, type: notification.type }, 'Failed to send notification');
  }
};

export default { initializeSocketIO, getIO, broadcastInventoryUpdate, sendUserNotification };
