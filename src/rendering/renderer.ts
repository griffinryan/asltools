export class BasicRenderer {
  private ctx: CanvasRenderingContext2D;
  private width: number;
  private height: number;

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable');
    this.ctx = ctx;
    this.width = canvas.clientWidth || 1280;
    this.height = canvas.clientHeight || 720;
    this.resize();

    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(rect.width, 640);
    this.height = Math.max(rect.height, 360);
    this.canvas.width = this.width;
    this.canvas.height = this.height;
  }

  draw() {
    this.ctx.clearRect(0, 0, this.width, this.height);
    const grad = this.ctx.createLinearGradient(0, 0, this.width, this.height);
    grad.addColorStop(0, 'rgba(80,190,255,0.15)');
    grad.addColorStop(1, 'rgba(8,11,19,0.8)');
    this.ctx.fillStyle = grad;
    this.ctx.fillRect(0, 0, this.width, this.height);

    this.ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    this.ctx.lineWidth = 1;
    for (let i = 0; i < 8; i++) {
      const y = (this.height / 8) * i;
      this.ctx.beginPath();
      this.ctx.moveTo(0, y);
      this.ctx.lineTo(this.width, y);
      this.ctx.stroke();
    }
  }
}
