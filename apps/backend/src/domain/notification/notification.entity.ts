import type { NotificationType as PrismaNotificationType } from '@prisma/client'

/**
 * Notification Entity
 *
 * Represents an in-app notification for users.
 * Supports multiple channels (in-app, email, SMS).
 *
 * Tipi: vedi l'enum `NotificationType` dello schema Prisma.
 */
export class Notification {
  private id: string
  private tenantId: string
  private userId: string
  private type: NotificationType
  private title: string
  private message: string
  private severity: NotificationSeverity
  private read: boolean
  private actionUrl?: string
  private metadata: Record<string, any>
  private createdAt: Date
  private readAt?: Date

  private constructor(params: {
    id: string
    tenantId: string
    userId: string
    type: NotificationType
    title: string
    message: string
    severity: NotificationSeverity
    actionUrl?: string
    metadata?: Record<string, any>
  }) {
    this.id = params.id
    this.tenantId = params.tenantId
    this.userId = params.userId
    this.type = params.type
    this.title = params.title
    this.message = params.message
    this.severity = params.severity
    this.read = false
    this.actionUrl = params.actionUrl
    this.metadata = params.metadata || {}
    this.createdAt = new Date()
  }

  static create(params: {
    id: string
    tenantId: string
    userId: string
    type: NotificationType
    title: string
    message: string
    severity: NotificationSeverity
    actionUrl?: string
    metadata?: Record<string, any>
  }): Notification {
    return new Notification(params)
  }

  /**
   * Ricostruisce una notifica già salvata, con lo stato di lettura e le date vere
   * (`create` invece parte sempre da «non letta, creata adesso»).
   */
  static ricostruisci(params: {
    id: string
    tenantId: string
    userId: string
    type: NotificationType
    title: string
    message: string
    severity: NotificationSeverity
    actionUrl?: string
    metadata?: Record<string, any>
    read: boolean
    createdAt: Date
    readAt?: Date | null
  }): Notification {
    const notification = new Notification(params)
    notification.read = params.read
    notification.createdAt = params.createdAt
    notification.readAt = params.readAt ?? undefined
    return notification
  }

  markAsRead(): void {
    if (!this.read) {
      this.read = true
      this.readAt = new Date()
    }
  }

  markAsUnread(): void {
    this.read = false
    this.readAt = undefined
  }

  // Getters
  getId(): string {
    return this.id
  }

  getTenantId(): string {
    return this.tenantId
  }

  getUserId(): string {
    return this.userId
  }

  getType(): NotificationType {
    return this.type
  }

  getTitle(): string {
    return this.title
  }

  getMessage(): string {
    return this.message
  }

  getSeverity(): NotificationSeverity {
    return this.severity
  }

  isRead(): boolean {
    return this.read
  }

  getActionUrl(): string | undefined {
    return this.actionUrl
  }

  getMetadata(): Record<string, any> {
    return this.metadata
  }

  getCreatedAt(): Date {
    return this.createdAt
  }

  getReadAt(): Date | undefined {
    return this.readAt
  }

  toPlainObject() {
    return {
      id: this.id,
      tenantId: this.tenantId,
      userId: this.userId,
      type: this.type,
      title: this.title,
      message: this.message,
      severity: this.severity,
      read: this.read,
      actionUrl: this.actionUrl,
      metadata: this.metadata,
      createdAt: this.createdAt,
      readAt: this.readAt,
    }
  }
}

// Il tipo deriva dall'enum Prisma: un valore nuovo nello schema non richiede modifiche qui.
export type NotificationType = PrismaNotificationType

// Notification severity - must match Prisma schema enum (no SUCCESS in Prisma)
export type NotificationSeverity = 'INFO' | 'WARNING' | 'ERROR'
