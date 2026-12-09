"use client";

import { useEffect, useRef } from "react";

type Particle = { x: number; y: number; vx: number; vy: number; radius: number };
type Meteor = { x: number; y: number; speed: number; length: number; life: number; maxLife: number };

export default function ParticleBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d", { alpha: true });
    if (!canvas || !context) return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    let width = 0;
    let height = 0;
    let frame = 0;
    let particles: Particle[] = [];
    let meteors: Meteor[] = [];
    let nextMeteorAt = 1800 + Math.random() * 2200;
    const pointer = { x: -1000, y: -1000 };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = width + "px";
      canvas.style.height = height + "px";
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.min(110, Math.max(48, Math.round((width * height) / 15000)));
      particles = Array.from({ length: count }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.32,
        vy: (Math.random() - 0.5) * 0.32,
        radius: Math.random() * 1.35 + 0.85,
      }));
    };

    const movePointer = (event: PointerEvent) => {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
    };
    const clearPointer = () => {
      pointer.x = -1000;
      pointer.y = -1000;
    };

    const draw = (now = 0) => {
      context.clearRect(0, 0, width, height);
      const light = document.documentElement.dataset.theme === "light";
      const dotColor = light ? "rgba(42, 105, 180, 0.72)" : "rgba(151, 198, 255, 0.88)";
      const lineColor = light ? "rgba(48, 112, 190, " : "rgba(125, 181, 255, ";

      // 偶尔划过一颗流星，保持低频、轻量，不遮挡主体内容
      if (!reduceMotion.matches && now >= nextMeteorAt) {
        meteors.push({
          x: width * (0.42 + Math.random() * 0.68),
          y: height * (Math.random() * 0.34 - 0.04),
          speed: 7 + Math.random() * 4,
          length: 90 + Math.random() * 95,
          life: 0,
          maxLife: 34 + Math.random() * 18,
        });
        nextMeteorAt = now + 5200 + Math.random() * 6200;
      }

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < -8) p.x = width + 8;
        if (p.x > width + 8) p.x = -8;
        if (p.y < -8) p.y = height + 8;
        if (p.y > height + 8) p.y = -8;

        const dxp = p.x - pointer.x;
        const dyp = p.y - pointer.y;
        const pointerDistance = Math.hypot(dxp, dyp);
        if (pointerDistance < 110 && pointerDistance > 0) {
          p.x += (dxp / pointerDistance) * 0.12;
          p.y += (dyp / pointerDistance) * 0.12;
        }

        context.beginPath();
        context.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        context.fillStyle = dotColor;
        context.fill();

        for (let j = i + 1; j < particles.length; j++) {
          const q = particles[j];
          const dx = p.x - q.x;
          const dy = p.y - q.y;
          const distance = Math.hypot(dx, dy);
          if (distance < 145) {
            const alpha = (1 - distance / 145) * (light ? 0.24 : 0.34);
            context.beginPath();
            context.moveTo(p.x, p.y);
            context.lineTo(q.x, q.y);
            context.strokeStyle = lineColor + alpha + ")";
            context.lineWidth = 0.65;
            context.stroke();
          }
        }
      }
      meteors = meteors.filter((meteor) => {
        meteor.life += 1;
        meteor.x -= meteor.speed * 0.78;
        meteor.y += meteor.speed * 0.62;
        const progress = meteor.life / meteor.maxLife;
        const fade = Math.min(1, progress * 5, (1 - progress) * 4);
        const tailX = meteor.x + meteor.length * 0.78;
        const tailY = meteor.y - meteor.length * 0.62;
        const gradient = context.createLinearGradient(tailX, tailY, meteor.x, meteor.y);
        gradient.addColorStop(0, "rgba(125, 181, 255, 0)");
        gradient.addColorStop(0.72, light ? "rgba(83, 145, 218, " + 0.18 * fade + ")" : "rgba(125, 181, 255, " + 0.42 * fade + ")");
        gradient.addColorStop(1, light ? "rgba(255, 255, 255, " + 0.9 * fade + ")" : "rgba(235, 246, 255, " + fade + ")");
        context.beginPath();
        context.moveTo(tailX, tailY);
        context.lineTo(meteor.x, meteor.y);
        context.strokeStyle = gradient;
        context.lineWidth = light ? 1.5 : 2;
        context.lineCap = "round";
        context.shadowBlur = light ? 8 : 14;
        context.shadowColor = light ? "rgba(83, 145, 218, 0.45)" : "rgba(145, 198, 255, 0.8)";
        context.stroke();
        context.shadowBlur = 0;
        return meteor.life < meteor.maxLife && meteor.x > -meteor.length && meteor.y < height + meteor.length;
      });

      if (!reduceMotion.matches) frame = window.requestAnimationFrame(draw);
    };

    resize();
    draw();
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", movePointer, { passive: true });
    window.addEventListener("pointerleave", clearPointer);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", movePointer);
      window.removeEventListener("pointerleave", clearPointer);
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden="true" className="particle-background" />;
}
