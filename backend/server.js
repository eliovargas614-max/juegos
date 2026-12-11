const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingTimeout: 30000,
  pingInterval: 10000
});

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
      id: j.jugadorId,
      nombre: j.nombre,
      color: j.color,
      fichas: j.fichas,
      conectado: j.conectado
    }))
  };
}

function pasarTurno(sala) {
  sala.dado = null;
  sala.esperandoMovimiento = false;
  sala.turnoIdx = (sala.turnoIdx + 1) % sala.jugadores.length;
  sala.mensaje = 'Turno de ' + sala.jugadores[sala.turnoIdx].nombre + ' (' + sala.jugadores[sala.turnoIdx].color + ')';
}

io.on('connection', (socket) => {
  socket.on('crear_sala', ({ nombre, jugadorId }) => {
    const codigo = generarCodigo();
    const jId = jugadorId || socket.id;
    const jugador = {
      jugadorId: jId,
      socketId: socket.id,
      nombre: (nombre || 'Jugador 1').trim().slice(0, 16),
      color: COLORES[0],
      fichas: [-1, -1, -1, -1],
      conectado: true,
      timerSalida: null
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
    socket.jugadorId = jId;
    socket.emit('unido_sala', { codigo, miId: jId, estado: estadoPublico(salas[codigo]) });
  });

  socket.on('unirse_sala', ({ codigo, nombre, jugadorId }) => {
    const cod = (codigo || '').trim().toUpperCase();
    const sala = salas[cod];
    if (!sala) return socket.emit('error_sala', 'La sala no existe o ya terminó.');

    const existente = jugadorId ? sala.jugadores.find(j => j.jugadorId === jugadorId) : null;
    if (existente) {
      if (existente.timerSalida) clearTimeout(existente.timerSalida);
      existente.socketId = socket.id;
      existente.conectado = true;
      socket.join(cod);
      socket.salaCodigo = cod;
      socket.jugadorId = existente.jugadorId;
      sala.mensaje = existente.nombre + ' volvió a la sala.';
      socket.emit('unido_sala', { codigo: cod, miId: existente.jugadorId, estado: estadoPublico(sala) });
      io.to(cod).emit('actualizar_estado', estadoPublico(sala));
      return;
    }

    if (sala.iniciada) return socket.emit('error_sala', 'La partida ya comenzó.');
    if (sala.jugadores.length >= 4) return socket.emit('error_sala', 'La sala está llena (máximo 4).');

    const jId = jugadorId || socket.id;
    const color = COLORES[sala.jugadores.length];
    const jugador = {
      jugadorId: jId,
      socketId: socket.id,
      nombre: (nombre || ('Jugador ' + (sala.jugadores.length + 1))).trim().slice(0, 16),
      color,
      fichas: [-1, -1, -1, -1],
      conectado: true,
      timerSalida: null
    };
    sala.jugadores.push(jugador);
    sala.mensaje = jugador.nombre + ' se unió como ' + color + '.';
    socket.join(cod);
    socket.salaCodigo = cod;
    socket.jugadorId = jId;
    socket.emit('unido_sala', { codigo: cod, miId: jId, estado: estadoPublico(sala) });
    io.to(cod).emit('actualizar_estado', estadoPublico(sala));
  });

  socket.on('iniciar_partida', () => {
    const sala = salas[socket.salaCodigo];
    if (!sala || sala.jugadores[0].jugadorId !== socket.jugadorId || sala.jugadores.length < 2) return;
    sala.iniciada = true;
    sala.turnoIdx = 0;
    sala.mensaje = '¡Comienza el juego! Turno de ' + sala.jugadores[0].nombre;
    io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
  });

  socket.on('tirar_dado', () => {
    const sala = salas[socket.salaCodigo];
    if (!sala || !sala.iniciada || sala.ganador || sala.esperandoMovimiento) return;
    const actual = sala.jugadores[sala.turnoIdx];
    if (actual.jugadorId !== socket.jugadorId) return;

    const dado = Math.floor(Math.random() * 6) + 1;
    sala.dado = dado;
    const validos = movimientosValidos(actual, dado);

    if (validos.length === 0) {
      sala.mensaje = actual.nombre + ' sacó ' + dado + ' pero no tiene movimientos.';
      io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
      setTimeout(() => {
        if (!salas[sala.codigo]) return;
        pasarTurno(sala);
        io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
      }, 1200);
    } else {
      sala.esperandoMovimiento = true;
      sala.mensaje = actual.nombre + ' sacó ' + dado + '. Elige una ficha.';
      io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
    }
  });

  socket.on('mover_ficha', ({ fichaIdx }) => {
    const sala = salas[socket.salaCodigo];
    if (!sala || !sala.iniciada || sala.ganador || !sala.esperandoMovimiento) return;
    const actual = sala.jugadores[sala.turnoIdx];
    if (actual.jugadorId !== socket.jugadorId) return;

    const validos = movimientosValidos(actual, sala.dado);
    if (!validos.includes(fichaIdx)) return;

    let nuevaPos = actual.fichas[fichaIdx] === -1 ? 0 : actual.fichas[fichaIdx] + sala.dado;
    actual.fichas[fichaIdx] = nuevaPos;

    let comio = false;
    const globalActual = posGlobal(actual.color, nuevaPos);
    if (globalActual !== -1 && !CASILLAS_SEGURAS.includes(globalActual)) {
      sala.jugadores.forEach((otro) => {
        if (otro.jugadorId === actual.jugadorId) return;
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
      sala.mensaje = '🏆 ¡' + actual.nombre + ' (' + actual.color + ') ganó la partida!';
      sala.esperandoMovimiento = false;
      io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
      return;
    }

    const repiteturno = sala.dado === 6 || comio || nuevaPos === 56;
    if (repiteturno) {
      const razon = comio ? '¡Comió ficha rival!' : (nuevaPos === 56 ? '¡Llegó a meta!' : '¡Sacó 6!');
      sala.dado = null;
      sala.esperandoMovimiento = false;
      sala.mensaje = razon + ' ' + actual.nombre + ' tira de nuevo.';
    } else {
      pasarTurno(sala);
    }
    io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
  });

  socket.on('disconnect', () => {
    const cod = socket.salaCodigo;
    const jId = socket.jugadorId;
    if (!cod || !salas[cod]) return;
    const sala = salas[cod];
    const jug = sala.jugadores.find(j => j.jugadorId === jId);
    if (!jug || jug.socketId !== socket.id) return;

    jug.conectado = false;
    sala.mensaje = jug.nombre + ' cambió de app (esperando reconexión...)';
    io.to(cod).emit('actualizar_estado', estadoPublico(sala));

    jug.timerSalida = setTimeout(() => {
      if (!salas[cod]) return;
      sala.jugadores = sala.jugadores.filter(j => j.jugadorId !== jId);
      if (sala.jugadores.length === 0) {
        delete salas[cod];
      } else {
        if (sala.turnoIdx >= sala.jugadores.length) sala.turnoIdx = 0;
        sala.mensaje = jug.nombre + ' abandonó la sala.';
        io.to(cod).emit('actualizar_estado', estadoPublico(sala));
      }
    }, 180000);
  });
});


// --- MOTOR MULTIJUGADOR X y 0 (TRES EN RAYA) ---
const salasXO = {};
const LINEAS_GANADORAS = [
  [0,1,2],[3,4,5],[6,7,8],
  [0,3,6],[1,4,7],[2,5,8],
  [0,4,8],[2,4,6]
];

function genCodigoXO() {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 4; i++) c += letras[Math.floor(Math.random() * letras.length)];
  return salasXO[c] ? genCodigoXO() : c;
}

function evaluarTableroXO(tab) {
  for (const [a, b, c] of LINEAS_GANADORAS) {
    if (tab[a] && tab[a] === tab[b] && tab[a] === tab[c]) {
      return { ganador: tab[a], linea: [a, b, c] };
    }
  }
  if (tab.every(celda => celda !== null)) return { ganador: 'empate', linea: [] };
  return null;
}

function estadoPublicoXO(s) {
  return {
    codigo: s.codigo,
    tablero: s.tablero,
    turno: s.turno,
    ganador: s.ganador,
    lineaGanadora: s.lineaGanadora,
    marcador: s.marcador,
    mensaje: s.mensaje,
    jugadores: s.jugadores.map(j => ({
      id: j.jugadorId,
      nombre: j.nombre,
      simbolo: j.simbolo,
      conectado: j.conectado
    }))
  };
}

io.on('connection', (socket) => {
  socket.on('xo_crear_sala', ({ nombre, jugadorId }) => {
    const codigo = genCodigoXO();
    const jId = jugadorId || socket.id;
    salasXO[codigo] = {
      codigo,
      tablero: Array(9).fill(null),
      turno: 'X',
      iniciaRonda: 'X',
      ganador: null,
      lineaGanadora: [],
      marcador: { X: 0, O: 0, empates: 0 },
      mensaje: 'Esperando al rival (O)...',
      jugadores: [{
        jugadorId: jId,
        socketId: socket.id,
        nombre: (nombre || 'Jugador X').trim().slice(0, 16),
        simbolo: 'X',
        conectado: true,
        timerSalida: null
      }]
    };
    socket.join('xo_' + codigo);
    socket.salaXO = codigo;
    socket.jugadorIdXO = jId;
    socket.emit('xo_unido_sala', { codigo, miId: jId, estado: estadoPublicoXO(salasXO[codigo]) });
  });

  socket.on('xo_unirse_sala', ({ codigo, nombre, jugadorId }) => {
    const cod = (codigo || '').trim().toUpperCase();
    const s = salasXO[cod];
    if (!s) return socket.emit('xo_error_sala', 'La sala no existe o ya terminó.');

    const existente = jugadorId ? s.jugadores.find(j => j.jugadorId === jugadorId) : null;
    if (existente) {
      if (existente.timerSalida) clearTimeout(existente.timerSalida);
      existente.socketId = socket.id;
      existente.conectado = true;
      socket.join('xo_' + cod);
      socket.salaXO = cod;
      socket.jugadorIdXO = existente.jugadorId;
      socket.emit('xo_unido_sala', { codigo: cod, miId: existente.jugadorId, estado: estadoPublicoXO(s) });
      io.to('xo_' + cod).emit('xo_actualizar_estado', estadoPublicoXO(s));
      return;
    }

    if (s.jugadores.length >= 2) return socket.emit('xo_error_sala', 'La sala ya está llena (2 jugadores).');

    const jId = jugadorId || socket.id;
    const jugO = {
      jugadorId: jId,
      socketId: socket.id,
      nombre: (nombre || 'Jugador O').trim().slice(0, 16),
      simbolo: 'O',
      conectado: true,
      timerSalida: null
    };
    s.jugadores.push(jugO);
    s.mensaje = '¡Listos! Turno de ' + s.jugadores[0].nombre + ' (X)';
    socket.join('xo_' + cod);
    socket.salaXO = cod;
    socket.jugadorIdXO = jId;
    socket.emit('xo_unido_sala', { codigo: cod, miId: jId, estado: estadoPublicoXO(s) });
    io.to('xo_' + cod).emit('xo_actualizar_estado', estadoPublicoXO(s));
  });

  socket.on('xo_jugar_casilla', ({ idx }) => {
    const s = salasXO[socket.salaXO];
    if (!s || s.ganador || s.jugadores.length < 2) return;
    if (idx < 0 || idx > 8 || s.tablero[idx] !== null) return;

    const jug = s.jugadores.find(j => j.jugadorId === socket.jugadorIdXO);
    if (!jug || jug.simbolo !== s.turno) return;

    s.tablero[idx] = jug.simbolo;
    const res = evaluarTableroXO(s.tablero);

    if (res) {
      s.ganador = res.ganador;
      s.lineaGanadora = res.linea;
      if (res.ganador === 'empate') {
        s.marcador.empates++;
        s.mensaje = '🤝 ¡Empate en esta ronda!';
      } else {
        s.marcador[res.ganador]++;
        s.mensaje = '🏆 ¡' + jug.nombre + ' (' + jug.simbolo + ') ganó la ronda!';
      }
    } else {
      s.turno = s.turno === 'X' ? 'O' : 'X';
      const sig = s.jugadores.find(j => j.simbolo === s.turno);
      s.mensaje = 'Turno de ' + (sig ? sig.nombre : s.turno) + ' (' + s.turno + ')';
    }
    io.to('xo_' + s.codigo).emit('xo_actualizar_estado', estadoPublicoXO(s));
  });

  socket.on('xo_nueva_ronda', () => {
    const s = salasXO[socket.salaXO];
    if (!s || s.jugadores.length < 2) return;
    s.tablero = Array(9).fill(null);
    s.ganador = null;
    s.lineaGanadora = [];
    s.iniciaRonda = s.iniciaRonda === 'X' ? 'O' : 'X';
    s.turno = s.iniciaRonda;
    const sig = s.jugadores.find(j => j.simbolo === s.turno);
    s.mensaje = 'Nueva ronda: empieza ' + (sig ? sig.nombre : s.turno) + ' (' + s.turno + ')';
    io.to('xo_' + s.codigo).emit('xo_actualizar_estado', estadoPublicoXO(s));
  });

  socket.on('disconnect', () => {
    const cod = socket.salaXO;
    const jId = socket.jugadorIdXO;
    if (!cod || !salasXO[cod]) return;
    const s = salasXO[cod];
    const jug = s.jugadores.find(j => j.jugadorId === jId);
    if (!jug || jug.socketId !== socket.id) return;
    jug.conectado = false;
    io.to('xo_' + cod).emit('xo_actualizar_estado', estadoPublicoXO(s));
    jug.timerSalida = setTimeout(() => {
      if (!salasXO[cod]) return;
      s.jugadores = s.jugadores.filter(j => j.jugadorId !== jId);
      if (s.jugadores.length === 0) delete salasXO[cod];
      else {
        s.mensaje = jug.nombre + ' salió de la sala.';
        io.to('xo_' + cod).emit('xo_actualizar_estado', estadoPublicoXO(s));
      }
    }, 180000);
  });
});

server.listen(3002, () => console.log('Servidor India (Ludo) con reconexion en puerto 3002'));
