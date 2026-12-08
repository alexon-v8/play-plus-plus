interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
}

interface FloatingText {
  x: number;
  y: number;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

const MAX_PARTICLES = 200;
const MAX_POPUPS = 24;

export class JuiceManager {
  private shakeIntensity = 0;
  private shakeTimer = 0;
  private shakeDuration = 0;
  private particles: Particle[] = [];
  private popups: FloatingText[] = [];

  triggerShake(intensity: number, duration: number): void {
    this.shakeIntensity = Math.max(this.shakeIntensity, Math.max(0, intensity));
    this.shakeDuration = Math.max(0.01, duration);
    this.shakeTimer = Math.max(this.shakeTimer, this.shakeDuration);
  }

  getOffset(): { x: number; y: number } {
    if (this.shakeTimer <= 0 || this.shakeIntensity <= 0) {
      return { x: 0, y: 0 };
    }
    const factor = this.shakeTimer / this.shakeDuration;
    const mag = this.shakeIntensity * factor;
    return {
      x: (Math.random() * 2 - 1) * mag,
      y: (Math.random() * 2 - 1) * mag,
    };
  }

  burst(x: number, y: number, color: string, count = 12): void {
    const spawnCount = Math.min(count, MAX_PARTICLES);
    for (let i = 0; i < spawnCount; i++) {
      if (this.particles.length >= MAX_PARTICLES) {
        this.particles.shift();
      }
      const angle = (Math.PI * 2 * i) / spawnCount + (Math.random() - 0.5) * 0.5;
      const speed = 70 + Math.random() * 190;
      const maxLife = 0.28 + Math.random() * 0.34;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 35,
        size: 2.5 + Math.random() * 3.5,
        color,
        life: maxLife,
        maxLife,
      });
    }
  }

  floatText(x: number, y: number, text: string, color = '#ffffff'): void {
    if (!text) return;
    if (this.popups.length >= MAX_POPUPS) {
      this.popups.shift();
    }
    const maxLife = 1.05;
    this.popups.push({
      x,
      y,
      vy: -42,
      text: text.length > 48 ? `${text.slice(0, 47)}…` : text,
      color,
      life: maxLife,
      maxLife,
    });
  }

  update(dt: number): void {
    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      if (this.shakeTimer === 0) {
        this.shakeIntensity = 0;
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      if (!p) continue;
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 320 * dt;
    }

    for (let i = this.popups.length - 1; i >= 0; i--) {
      const pop = this.popups[i];
      if (!pop) continue;
      pop.life -= dt;
      if (pop.life <= 0) {
        this.popups.splice(i, 1);
        continue;
      }
      pop.y += pop.vy * dt;
    }
  }

  draw(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (!p) continue;
      const alpha = Math.max(0, Math.min(1, p.life / p.maxLife));
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - p.size * 0.5, p.y - p.size * 0.5, p.size, p.size);
    }

    ctx.font = 'bold 13px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < this.popups.length; i++) {
      const pop = this.popups[i];
      if (!pop) continue;
      const alpha = Math.max(0, Math.min(1, pop.life / pop.maxLife));
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(5, 8, 20, 0.85)';
      ctx.strokeText(pop.text, pop.x, pop.y);
      ctx.fillStyle = pop.color;
      ctx.fillText(pop.text, pop.x, pop.y);
    }
    ctx.restore();
  }

  clear(): void {
    this.shakeIntensity = 0;
    this.shakeTimer = 0;
    this.particles = [];
    this.popups = [];
  }
}
