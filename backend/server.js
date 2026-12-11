const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.get('/api/salud', (req, res) => res.json({ ok: true, juego: 'India (Ludo)' }));

const COLORES = ['rojo', 'verde', 'amarillo', 'azul'];
const OFFSET_SALIDA = { rojo: 0, verde: 13, amarillo: 26, azul: 39 };
const CASILLAS_SEGURAS = [0, 8, 13, 21, 26, 34, 39, 47];
const salas = {};

function generarCodigo() {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 4; i++) c += letras[Math.floor(Math.random() * letras.length)];
  return salas[c] ? generarCodigo() : c;
}

function posGlobal(color, progreso) {
  if (progreso < 0 || progreso > 50) return -1;
  return (OFFSET_SALIDA[color] + progreso) % 52;
}

function movimientosValidos(jugador, dado) {
  const movs = [];
  jugador.fichas.forEach((p, idx) => {
    if (p === -1 && dado === 6) movs.push(idx);
    else if (p >= 0 && p + dado <= 56) movs.push(idx);
  });
  return movs;
}

function estadoPublico(sala) {
  return {
    codigo: sala.codigo,
    iniciada: sala.iniciada,
    turnoIdx: sala.turnoIdx,
    dado: sala.dado,
    esperandoMovimiento: sala.esperandoMovimiento,
    ganador: sala.ganador,
    mensaje: sala.mensaje,
    jugadores: sala.jugadores.map(j => ({
      id: j.id,
      nombre: j.nombre,
      color: j.color,
      fichas: j.fichas
    }))
  };
}

function pasarTurno(sala) {
  sala.dado = null;
  sala.esperandoMovimiento = false;
  sala.turnoIdx = (sala.turnoIdx + 1) % sala.jugadores.length;
  sala.mensaje = `Turno de ${sala.jugadores[sala.turnoIdx].nombre} (${sala.jugadores[sala.turnoIdx].color})`;
}

io.on('connection', (socket) => {
  socket.on('crear_sala', ({ nombre }) => {
    const codigo = generarCodigo();
    const jugador = {
      id: socket.id,
      nombre: (nombre || 'Jugador 1').trim().slice(0, 16),
      color: COLORES[0],
      fichas: [-1, -1, -1, -1]
    };
    salas[codigo] = {
      codigo,
      iniciada: false,
      jugadores: [jugador],
      turnoIdx: 0,
      dado: null,
      esperandoMovimiento: false,
      ganador: null,
      mensaje: 'Esperando jugadores...'
    };
    socket.join(codigo);
    socket.salaCodigo = codigo;
    socket.emit('unido_sala', { codigo, miId: socket.id, estado: estadoPublico(salas[codigo]) });
  });

  socket.on('unirse_sala', ({ codigo, nombre }) => {
    const cod = (codigo || '').trim().toUpperCase();
    const sala = salas[cod];
    if (!sala) return socket.emit('error_sala', 'La sala no existe o ya terminó.');
    if (sala.iniciada) return socket.emit('error_sala', 'La partida ya comenzó.');
    if (sala.jugadores.length >= 4) return socket.emit('error_sala', 'La sala está llena (máximo 4).');

    const color = COLORES[sala.jugadores.length];
    const jugador = {
      id: socket.id,
      nombre: (nombre || `Jugador ${sala.jugadores.length + 1}`).trim().slice(0, 16),
      color,
      fichas: [-1, -1, -1, -1]
    };
    sala.jugadores.push(jugador);
    sala.mensaje = `${jugador.nombre} se unió como ${color}.`;
    socket.join(cod);
    socket.salaCodigo = cod;
    socket.emit('unido_sala', { codigo: cod, miId: socket.id, estado: estadoPublico(sala) });
    io.to(cod).emit('actualizar_estado', estadoPublico(sala));
  });

  socket.on('iniciar_partida', () => {
    const sala = salas[socket.salaCodigo];
    if (!sala || sala.jugadores[0].id !== socket.id || sala.jugadores.length < 2) return;
    sala.iniciada = true;
    sala.turnoIdx = 0;
    sala.mensaje = `¡Comienza el juego! Turno de ${sala.jugadores[0].nombre}`;
    io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
  });

  socket.on('tirar_dado', () => {
    const sala = salas[socket.salaCodigo];
    if (!sala || !sala.iniciada || sala.ganador || sala.esperandoMovimiento) return;
    const actual = sala.jugadores[sala.turnoIdx];
    if (actual.id !== socket.id) return;

    const dado = Math.floor(Math.random() * 6) + 1;
    sala.dado = dado;
    const validos = movimientosValidos(actual, dado);

    if (validos.length === 0) {
      sala.mensaje = `${actual.nombre} sacó ${dado} pero no tiene movimientos.`;
      io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
      setTimeout(() => {
        if (!salas[sala.codigo]) return;
        pasarTurno(sala);
        io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
      }, 1200);
    } else {
      sala.esperandoMovimiento = true;
      sala.mensaje = `${actual.nombre} sacó ${dado}. Elige una ficha.`;
      io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
    }
  });

  socket.on('mover_ficha', ({ fichaIdx }) => {
    const sala = salas[socket.salaCodigo];
    if (!sala || !sala.iniciada || sala.ganador || !sala.esperandoMovimiento) return;
    const actual = sala.jugadores[sala.turnoIdx];
    if (actual.id !== socket.id) return;

    const validos = movimientosValidos(actual, sala.dado);
    if (!validos.includes(fichaIdx)) return;

    let nuevaPos = actual.fichas[fichaIdx] === -1 ? 0 : actual.fichas[fichaIdx] + sala.dado;
    actual.fichas[fichaIdx] = nuevaPos;

    let comio = false;
    const globalActual = posGlobal(actual.color, nuevaPos);
    if (globalActual !== -1 && !CASILLAS_SEGURAS.includes(globalActual)) {
      sala.jugadores.forEach((otro) => {
        if (otro.id === actual.id) return;
        otro.fichas = otro.fichas.map((p) => {
          if (posGlobal(otro.color, p) === globalActual) {
            comio = true;
            return -1;
          }
          return p;
        });
      });
    }

    if (actual.fichas.every((p) => p === 56)) {
      sala.ganador = actual.nombre;
      sala.mensaje = `🏆 ¡${actual.nombre} (${actual.color}) ganó la partida!`;
      sala.esperandoMovimiento = false;
      io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
      return;
    }

    const repiteturno = sala.dado === 6 || comio || nuevaPos === 56;
    if (repiteturno) {
      const razon = comio ? '¡Comió ficha rival!' : (nuevaPos === 56 ? '¡Llegó a meta!' : '¡Sacó 6!');
      sala.dado = null;
      sala.esperandoMovimiento = false;
      sala.mensaje = `${razon} ${actual.nombre} tira de nuevo.`;
    } else {
      pasarTurno(sala);
    }
    io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
  });

  socket.on('disconnect', () => {
    const cod = socket.salaCodigo;
    if (!cod || !salas[cod]) return;
    const sala = salas[cod];
    sala.jugadores = sala.jugadores.filter(j => j.id !== socket.id);
    if (sala.jugadores.length === 0) {
      delete salas[cod];
    } else {
      if (sala.turnoIdx >= sala.jugadores.length) sala.turnoIdx = 0;
      sala.mensaje = 'Un jugador salió de la sala.';
      io.to(cod).emit('actualizar_estado', estadoPublico(sala));
    }
  });
});

server.listen(3002, () => console.log('Servidor India (Ludo) en puerto 3002'));
