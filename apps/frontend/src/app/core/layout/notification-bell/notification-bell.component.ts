import { Component, DestroyRef, inject, signal, OnInit } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { CommonModule } from '@angular/common'
import { BadgeModule } from 'primeng/badge'
import { ButtonModule } from 'primeng/button'
import { OverlayPanelModule } from 'primeng/overlaypanel'
import { TagModule } from 'primeng/tag'
import { HttpClient } from '@angular/common/http'
import { environment } from '../../../../environments/environment'
import { Router, RouterLink } from '@angular/router'
import { interval } from 'rxjs'
import { iconaNotifica, percorsoInternoNotifica } from '../../notifiche/percorso-notifica'

@Component({
  selector: 'app-notification-bell',
  standalone: true,
  imports: [CommonModule, RouterLink, BadgeModule, ButtonModule, OverlayPanelModule, TagModule],
  template: `
    <p-button
      icon="pi pi-bell"
      [rounded]="true"
      [text]="true"
      [badge]="getBadgeValue()"
      badgeSeverity="danger"
      ariaLabel="Notifiche"
      (onClick)="op.toggle($event); loadNotifications()"
    />

    <p-overlayPanel #op [style]="{ width: '400px' }">
      <ng-template pTemplate="content">
        <div class="notification-panel">
          <div class="flex justify-content-between align-items-center mb-3">
            <h3 class="m-0">Notifiche</h3>
            <p-button
              label="Segna tutte lette"
              [text]="true"
              size="small"
              (onClick)="markAllRead()"
              *ngIf="unreadCount() > 0"
            />
          </div>

          <div class="notifications-list" *ngIf="notifications().length > 0">
            <div
              *ngFor="let n of notifications()"
              class="notification-item"
              [class.unread]="!n.read"
              (click)="apri(n); op.hide()"
            >
              <div class="flex gap-2">
                <i [class]="icona(n)" [style.color]="getColor(n.severity)"></i>
                <div class="flex-1">
                  <p class="font-semibold mb-1">{{ n.title }}</p>
                  <p class="text-sm text-gray-600">{{ n.message }}</p>
                  <p class="text-xs text-gray-500 mt-1">
                    {{ formatDate(n.createdAt) }}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div *ngIf="notifications().length === 0" class="text-center py-4 text-gray-500">
            Nessuna notifica
          </div>

          <a
            routerLink="/notifications"
            class="notification-tutte"
            data-testid="notifiche-tutte"
            (click)="op.hide()"
            >Tutte le notifiche</a
          >
        </div>
      </ng-template>
    </p-overlayPanel>
  `,
  styles: [
    `
      .notification-panel {
        padding: 1rem;
      }

      .notification-tutte {
        display: block;
        margin-top: var(--spacing-md);
        text-align: center;
      }

      .notifications-list {
        max-height: 400px;
        overflow-y: auto;
      }

      .notification-item {
        padding: var(--spacing-md);
        border-bottom: 1px solid var(--surface-border);
        cursor: pointer;
        transition: background var(--transition-fast);
      }

      .notification-item:hover {
        background: var(--surface-hover);
      }

      .notification-item.unread {
        background: var(--color-info-bg);
      }
    `,
  ],
})
export class NotificationBellComponent implements OnInit {
  private readonly http = inject(HttpClient)
  private readonly distruzione = inject(DestroyRef)
  private readonly router = inject(Router)
  private readonly apiUrl = `${environment.apiUrl}/notifications`

  protected readonly notifications = signal<any[]>([])
  protected readonly unreadCount = signal(0)

  ngOnInit(): void {
    this.loadUnreadCount()
    // Poll every 30 seconds
    interval(30000)
      .pipe(takeUntilDestroyed(this.distruzione))
      .subscribe(() => this.loadUnreadCount())
  }

  protected getBadgeValue(): string | undefined {
    const count = this.unreadCount()
    return count > 0 ? String(count) : undefined
  }

  protected async loadNotifications(): Promise<void> {
    const data = await this.http.get<any[]>(this.apiUrl).toPromise()
    this.notifications.set(data || [])
  }

  protected async loadUnreadCount(): Promise<void> {
    const data = await this.http.get<{ count: number }>(`${this.apiUrl}/unread-count`).toPromise()
    this.unreadCount.set(data?.count || 0)
  }

  protected async markRead(id: string): Promise<void> {
    await this.http.post(`${this.apiUrl}/${id}/mark-read`, {}).toPromise()
    this.loadUnreadCount()
    this.loadNotifications()
  }

  protected async markAllRead(): Promise<void> {
    await this.http.post(`${this.apiUrl}/mark-all-read`, {}).toPromise()
    this.unreadCount.set(0)
    this.loadNotifications()
  }

  protected icona(n: { type: string; severity: string }): string {
    return iconaNotifica(n.type, n.severity)
  }

  /** Segna letta la notifica e, se ha un percorso interno valido, ci naviga. */
  protected async apri(n: { id: string; actionUrl?: string | null }): Promise<void> {
    const destinazione = percorsoInternoNotifica(n.actionUrl)
    await this.markRead(n.id)
    if (destinazione) await this.router.navigateByUrl(destinazione)
  }

  protected getColor(severity: string): string {
    const colors: Record<string, string> = {
      INFO: 'var(--color-info)',
      WARNING: 'var(--color-warning)',
      ERROR: 'var(--color-danger)',
      SUCCESS: 'var(--color-success)',
    }
    return colors[severity] || 'var(--text-tertiary)'
  }

  protected formatDate(date: string | Date): string {
    const d = new Date(date)
    const now = new Date()
    const diff = now.getTime() - d.getTime()
    const minutes = Math.floor(diff / 60000)
    const hours = Math.floor(diff / 3600000)
    const days = Math.floor(diff / 86400000)

    if (minutes < 1) return 'Ora'
    if (minutes < 60) return `${minutes}min fa`
    if (hours < 24) return `${hours}h fa`
    return `${days}g fa`
  }
}
