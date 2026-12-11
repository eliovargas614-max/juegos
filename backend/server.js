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
  function elegirFichaBotLudo(sala, bot, dado) {
    const validos = movimientosValidos(bot, dado);
    if (!validos.length) return -1;
    let mejorIdx = validos[0];
    let mejorPuntaje = -999;

    for (const idx of validos) {
      let puntaje = 0;
      const progActual = bot.fichas[idx];
      const nuevaPos = progActual === -1 ? 0 : progActual + dado;

      if (nuevaPos === 56) puntaje += 100;
      if (progActual === -1 && dado === 6) puntaje += 70;

      const globalPos = posGlobal(bot.color, nuevaPos);
      if (globalPos !== -1 && !CASILLAS_SEGURAS.includes(globalPos)) {
        const come = sala.jugadores.some(otro =>
          otro.jugadorId !== bot.jugadorId &&
          otro.fichas.some(op => posGlobal(otro.color, op) === globalPos)
        );
        if (come) puntaje += 120;
      }
      if (globalPos !== -1 && CASILLAS_SEGURAS.includes(globalPos)) puntaje += 35;
      puntaje += nuevaPos;

      if (puntaje > mejorPuntaje) {
        mejorPuntaje = puntaje;
        mejorIdx = idx;
      }
    }
    return mejorIdx;
  }

  function ejecutarTurnoBotLudo(sala) {
    if (!sala || !sala.iniciada || sala.ganador || sala.esperandoMovimiento) return;
    const actual = sala.jugadores[sala.turnoIdx];
    if (!actual || !actual.esBot) return;

    setTimeout(() => {
      if (!salas[sala.codigo] || sala.ganador) return;
      const bot = sala.jugadores[sala.turnoIdx];
      if (!bot || !bot.esBot) return;

      const dado = Math.floor(Math.random() * 6) + 1;
      sala.dado = dado;
      const validos = movimientosValidos(bot, dado);

      if (validos.length === 0) {
        sala.mensaje = bot.nombre + ' sacó ' + dado + ' pero no tiene movimientos.';
        io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
        setTimeout(() => {
          if (!salas[sala.codigo]) return;
          pasarTurno(sala);
          io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
          ejecutarTurnoBotLudo(sala);
        }, 1100);
        return;
      }

      sala.esperandoMovimiento = true;
      sala.mensaje = bot.nombre + ' sacó ' + dado + '...';
      io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));

      setTimeout(() => {
        if (!salas[sala.codigo] || sala.ganador) return;
        const fichaIdx = elegirFichaBotLudo(sala, bot, dado);
        if (fichaIdx === -1) return;

        const nuevaPos = bot.fichas[fichaIdx] === -1 ? 0 : bot.fichas[fichaIdx] + dado;
        bot.fichas[fichaIdx] = nuevaPos;

        let comio = false;
        const globalActual = posGlobal(bot.color, nuevaPos);
        if (globalActual !== -1 && !CASILLAS_SEGURAS.includes(globalActual)) {
          sala.jugadores.forEach((otro) => {
            if (otro.jugadorId === bot.jugadorId) return;
            otro.fichas = otro.fichas.map((p) => {
              if (posGlobal(otro.color, p) === globalActual) {
                comio = true;
                return -1;
              }
              return p;
            });
          });
        }

        if (bot.fichas.every((p) => p === 56)) {
          sala.ganador = bot.nombre;
          sala.mensaje = ' ¡' + bot.nombre + ' (' + bot.color + ') ganó la partida!';
          sala.esperandoMovimiento = false;
          io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
          return;
        }

        const repiteturno = dado === 6 || comio || nuevaPos === 56;
        if (repiteturno) {
          const razon = comio ? '¡Comió ficha!' : (nuevaPos === 56 ? '¡Llegó a meta!' : '¡Sacó 6!');
          sala.dado = null;
          sala.esperandoMovimiento = false;
          sala.mensaje = razon + ' ' + bot.nombre + ' tira de nuevo.';
          io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
          ejecutarTurnoBotLudo(sala);
        } else {
          pasarTurno(sala);
          io.to(sala.codigo).emit('actualizar_estado', estadoPublico(sala));
          ejecutarTurnoBotLudo(sala);
        }
      }, 750);
    }, 800);
  }

  socket.on('ludo_crear_bot', ({ nombre, jugadorId }) => {
    const codigo = generarCodigo();
    const jId = jugadorId || socket.id;
    const nom = (nombre || 'Jugador 1').trim().slice(0, 16);
    salas[codigo] = {
      codigo,
      iniciada: true,
      turnoIdx: 0,
      dado: null,
      esperandoMovimiento: false,
      ganador: null,
      mensaje: '¡Partida contra el Bot! Tu turno (' + nom + ')',
      jugadores: [
        {
          jugadorId: jId,
          socketId: socket.id,
          nombre: nom,
          color: COLORES[0],
          fichas: [-1, -1, -1, -1],
          conectado: true,
          timerSalida: null
        },
        {
          jugadorId: 'bot_ludo',
          socketId: 'bot',
          nombre: '🤖 Bot',
          color: COLORES[1],
          fichas: [-1, -1, -1, -1],
          conectado: true,
          esBot: true,
          timerSalida: null
        }
      ]
    };
    socket.join(codigo);
    socket.salaCodigo = codigo;
    socket.jugadorId = jId;
    socket.emit('unido_sala', { codigo, miId: jId, estado: estadoPublico(salas[codigo]) });
  });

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
        ejecutarTurnoBotLudo(sala);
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
    ejecutarTurnoBotLudo(sala);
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
  function elegirCasillaBotXO(tab, simBot) {
    const simHumano = simBot === 'X' ? 'O' : 'X';
    const libres = tab.map((v, i) => v === null ? i : -1).filter(i => i !== -1);
    if (!libres.length) return -1;
    for (const sim of [simBot, simHumano]) {
      for (const i of libres) {
        const copia = [...tab];
        copia[i] = sim;
        const r = evaluarTableroXO(copia);
        if (r && r.ganador === sim) return i;
      }
    }
    if (libres.includes(4)) return 4;
    const esquinas = [0, 2, 6, 8].filter(i => libres.includes(i));
    if (esquinas.length) return esquinas[Math.floor(Math.random() * esquinas.length)];
    return libres[Math.floor(Math.random() * libres.length)];
  }

  function ejecutarTurnoBotXO(s) {
    if (!s || s.ganador) return;
    const bot = s.jugadores.find(j => j.esBot && j.simbolo === s.turno);
    if (!bot) return;
    setTimeout(() => {
      if (!salasXO[s.codigo] || s.ganador || s.turno !== bot.simbolo) return;
      const idx = elegirCasillaBotXO(s.tablero, bot.simbolo);
      if (idx === -1) return;
      s.tablero[idx] = bot.simbolo;
      const res = evaluarTableroXO(s.tablero);
      if (res) {
        s.ganador = res.ganador;
        s.lineaGanadora = res.linea;
        if (res.ganador === 'empate') {
          s.marcador.empates++;
          s.mensaje = ' ¡Empate en esta ronda!';
        } else {
          s.marcador[res.ganador]++;
          s.mensaje = ' ¡' + bot.nombre + ' (' + bot.simbolo + ') ganó la ronda!';
        }
      } else {
        s.turno = s.turno === 'X' ? 'O' : 'X';
        const sig = s.jugadores.find(j => j.simbolo === s.turno);
        s.mensaje = 'Turno de ' + (sig ? sig.nombre : s.turno) + ' (' + s.turno + ')';
      }
      io.to('xo_' + s.codigo).emit('xo_actualizar_estado', estadoPublicoXO(s));
    }, 550);
  }

  socket.on('xo_crear_bot', ({ nombre, jugadorId }) => {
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
      mensaje: '¡Listos! Turno de ' + (nombre || 'Tú').trim().slice(0, 16) + ' (X)',
      jugadores: [
        {
          jugadorId: jId,
          socketId: socket.id,
          nombre: (nombre || 'Jugador X').trim().slice(0, 16),
          simbolo: 'X',
          conectado: true,
          timerSalida: null
        },
        {
          jugadorId: 'bot_xo',
          socketId: 'bot',
          nombre: '🤖 Bot',
          simbolo: 'O',
          conectado: true,
          esBot: true,
          timerSalida: null
        }
      ]
    };
    socket.join('xo_' + codigo);
    socket.salaXO = codigo;
    socket.jugadorIdXO = jId;
    socket.emit('xo_unido_sala', { codigo, miId: jId, estado: estadoPublicoXO(salasXO[codigo]) });
  });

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
    ejecutarTurnoBotXO(s);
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
    ejecutarTurnoBotXO(s);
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

// --- MOTOR MULTIJUGADOR CONECTA 4 ---
const salasC4 = {};

function genCodigoC4() {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 4; i++) c += letras[Math.floor(Math.random() * letras.length)];
  return salasC4[c] ? genCodigoC4() : c;
}

function evaluarC4(tab) {
  const dirs = [[0,1],[1,0],[1,1],[1,-1]];
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 7; c++) {
      const ficha = tab[r][c];
      if (!ficha) continue;
      for (const [dr, dc] of dirs) {
        const linea = [[r, c]];
        for (let k = 1; k < 4; k++) {
          const nr = r + dr * k;
          const nc = c + dc * k;
          if (nr >= 0 && nr < 6 && nc >= 0 && nc < 7 && tab[nr][nc] === ficha) {
            linea.push([nr, nc]);
          } else break;
        }
        if (linea.length === 4) return { ganador: ficha, linea };
      }
    }
  }
  if (tab[0].every(celda => celda !== null)) return { ganador: 'empate', linea: [] };
  return null;
}

function estadoPublicoC4(s) {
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
      color: j.color,
      conectado: j.conectado
    }))
  };
}

io.on('connection', (socket) => {
  function elegirColBotC4(tab, colorBot) {
    const colorHum = colorBot === 'rojo' ? 'amarillo' : 'rojo';
    const colsValidas = [3, 2, 4, 1, 5, 0, 6].filter(c => tab[0][c] === null);
    if (!colsValidas.length) return -1;
    const simular = (col, color) => {
      const copia = tab.map(fila => [...fila]);
      for (let r = 5; r >= 0; r--) {
        if (copia[r][col] === null) { copia[r][col] = color; break; }
      }
      return evaluarC4(copia);
    };
    for (const col of colsValidas) {
      const r = simular(col, colorBot);
      if (r && r.ganador === colorBot) return col;
    }
    for (const col of colsValidas) {
      const r = simular(col, colorHum);
      if (r && r.ganador === colorHum) return col;
    }
    return colsValidas[0];
  }

  function ejecutarTurnoBotC4(s) {
    if (!s || s.ganador) return;
    const bot = s.jugadores.find(j => j.esBot && j.color === s.turno);
    if (!bot) return;
    setTimeout(() => {
      if (!salasC4[s.codigo] || s.ganador || s.turno !== bot.color) return;
      const col = elegirColBotC4(s.tablero, bot.color);
      if (col === -1) return;
      let filaLibre = -1;
      for (let r = 5; r >= 0; r--) {
        if (s.tablero[r][col] === null) { filaLibre = r; break; }
      }
      if (filaLibre === -1) return;
      s.tablero[filaLibre][col] = bot.color;
      const res = evaluarC4(s.tablero);
      if (res) {
        s.ganador = res.ganador;
        s.lineaGanadora = res.linea;
        if (res.ganador === 'empate') {
          s.marcador.empates++;
          s.mensaje = ' ¡Tablero lleno! Empate.';
        } else {
          s.marcador[res.ganador]++;
          s.mensaje = ' ¡' + bot.nombre + ' conectó 4 y ganó la ronda!';
        }
      } else {
        s.turno = s.turno === 'rojo' ? 'amarillo' : 'rojo';
        const sig = s.jugadores.find(j => j.color === s.turno);
        const colorTxt = s.turno === 'rojo' ? 'Rojo' : 'Amarillo';
        s.mensaje = 'Turno de ' + (sig ? sig.nombre : colorTxt) + ' (' + colorTxt + ')';
      }
      io.to('c4_' + s.codigo).emit('c4_actualizar_estado', estadoPublicoC4(s));
    }, 550);
  }

  socket.on('c4_crear_bot', ({ nombre, jugadorId }) => {
    const codigo = genCodigoC4();
    const jId = jugadorId || socket.id;
    salasC4[codigo] = {
      codigo,
      tablero: Array.from({ length: 6 }, () => Array(7).fill(null)),
      turno: 'rojo',
      iniciaRonda: 'rojo',
      ganador: null,
      lineaGanadora: [],
      marcador: { rojo: 0, amarillo: 0, empates: 0 },
      mensaje: '¡Listos! Turno de ' + (nombre || 'Tú').trim().slice(0, 16) + ' (Rojo)',
      jugadores: [
        {
          jugadorId: jId,
          socketId: socket.id,
          nombre: (nombre || 'Jugador Rojo').trim().slice(0, 16),
          color: 'rojo',
          conectado: true,
          timerSalida: null
        },
        {
          jugadorId: 'bot_c4',
          socketId: 'bot',
          nombre: '🤖 Bot',
          color: 'amarillo',
          conectado: true,
          esBot: true,
          timerSalida: null
        }
      ]
    };
    socket.join('c4_' + codigo);
    socket.salaC4 = codigo;
    socket.jugadorIdC4 = jId;
    socket.emit('c4_unido_sala', { codigo, miId: jId, estado: estadoPublicoC4(salasC4[codigo]) });
  });

  socket.on('c4_crear_sala', ({ nombre, jugadorId }) => {
    const codigo = genCodigoC4();
    const jId = jugadorId || socket.id;
    salasC4[codigo] = {
      codigo,
      tablero: Array.from({ length: 6 }, () => Array(7).fill(null)),
      turno: 'rojo',
      iniciaRonda: 'rojo',
      ganador: null,
      lineaGanadora: [],
      marcador: { rojo: 0, amarillo: 0, empates: 0 },
      mensaje: 'Esperando al rival (Amarillo)...',
      jugadores: [{
        jugadorId: jId,
        socketId: socket.id,
        nombre: (nombre || 'Jugador Rojo').trim().slice(0, 16),
        color: 'rojo',
        conectado: true,
        timerSalida: null
      }]
    };
    socket.join('c4_' + codigo);
    socket.salaC4 = codigo;
    socket.jugadorIdC4 = jId;
    socket.emit('c4_unido_sala', { codigo, miId: jId, estado: estadoPublicoC4(salasC4[codigo]) });
  });

  socket.on('c4_unirse_sala', ({ codigo, nombre, jugadorId }) => {
    const cod = (codigo || '').trim().toUpperCase();
    const s = salasC4[cod];
    if (!s) return socket.emit('c4_error_sala', 'La sala no existe o ya terminó.');

    const existente = jugadorId ? s.jugadores.find(j => j.jugadorId === jugadorId) : null;
    if (existente) {
      if (existente.timerSalida) clearTimeout(existente.timerSalida);
      existente.socketId = socket.id;
      existente.conectado = true;
      socket.join('c4_' + cod);
      socket.salaC4 = cod;
      socket.jugadorIdC4 = existente.jugadorId;
      socket.emit('c4_unido_sala', { codigo: cod, miId: existente.jugadorId, estado: estadoPublicoC4(s) });
      io.to('c4_' + cod).emit('c4_actualizar_estado', estadoPublicoC4(s));
      return;
    }

    if (s.jugadores.length >= 2) return socket.emit('c4_error_sala', 'La sala ya está llena (2 jugadores).');

    const jId = jugadorId || socket.id;
    const jugAm = {
      jugadorId: jId,
      socketId: socket.id,
      nombre: (nombre || 'Jugador Amarillo').trim().slice(0, 16),
      color: 'amarillo',
      conectado: true,
      timerSalida: null
    };
    s.jugadores.push(jugAm);
    s.mensaje = '¡Listos! Turno de ' + s.jugadores[0].nombre + ' (Rojo)';
    socket.join('c4_' + cod);
    socket.salaC4 = cod;
    socket.jugadorIdC4 = jId;
    socket.emit('c4_unido_sala', { codigo: cod, miId: jId, estado: estadoPublicoC4(s) });
    io.to('c4_' + cod).emit('c4_actualizar_estado', estadoPublicoC4(s));
  });

  socket.on('c4_soltar_ficha', ({ col }) => {
    const s = salasC4[socket.salaC4];
    if (!s || s.ganador || s.jugadores.length < 2) return;
    if (col < 0 || col > 6) return;

    const jug = s.jugadores.find(j => j.jugadorId === socket.jugadorIdC4);
    if (!jug || jug.color !== s.turno) return;

    let filaLibre = -1;
    for (let r = 5; r >= 0; r--) {
      if (s.tablero[r][col] === null) {
        filaLibre = r;
        break;
      }
    }
    if (filaLibre === -1) return;

    s.tablero[filaLibre][col] = jug.color;
    const res = evaluarC4(s.tablero);

    if (res) {
      s.ganador = res.ganador;
      s.lineaGanadora = res.linea;
      if (res.ganador === 'empate') {
        s.marcador.empates++;
        s.mensaje = '🤝 ¡Tablero lleno! Empate.';
      } else {
        s.marcador[res.ganador]++;
        s.mensaje = '🏆 ¡' + jug.nombre + ' conectó 4 y ganó la ronda!';
      }
    } else {
      s.turno = s.turno === 'rojo' ? 'amarillo' : 'rojo';
      const sig = s.jugadores.find(j => j.color === s.turno);
      const colorTxt = s.turno === 'rojo' ? 'Rojo' : 'Amarillo';
      s.mensaje = 'Turno de ' + (sig ? sig.nombre : colorTxt) + ' (' + colorTxt + ')';
    }
    io.to('c4_' + s.codigo).emit('c4_actualizar_estado', estadoPublicoC4(s));
    ejecutarTurnoBotC4(s);
  });

  socket.on('c4_nueva_ronda', () => {
    const s = salasC4[socket.salaC4];
    if (!s || s.jugadores.length < 2) return;
    s.tablero = Array.from({ length: 6 }, () => Array(7).fill(null));
    s.ganador = null;
    s.lineaGanadora = [];
    s.iniciaRonda = s.iniciaRonda === 'rojo' ? 'amarillo' : 'rojo';
    s.turno = s.iniciaRonda;
    const sig = s.jugadores.find(j => j.color === s.turno);
    const colorTxt = s.turno === 'rojo' ? 'Rojo' : 'Amarillo';
    s.mensaje = 'Nueva ronda: empieza ' + (sig ? sig.nombre : colorTxt) + ' (' + colorTxt + ')';
    io.to('c4_' + s.codigo).emit('c4_actualizar_estado', estadoPublicoC4(s));
    ejecutarTurnoBotC4(s);
  });

  socket.on('disconnect', () => {
    const cod = socket.salaC4;
    const jId = socket.jugadorIdC4;
    if (!cod || !salasC4[cod]) return;
    const s = salasC4[cod];
    const jug = s.jugadores.find(j => j.jugadorId === jId);
    if (!jug || jug.socketId !== socket.id) return;
    jug.conectado = false;
    io.to('c4_' + cod).emit('c4_actualizar_estado', estadoPublicoC4(s));
    jug.timerSalida = setTimeout(() => {
      if (!salasC4[cod]) return;
      s.jugadores = s.jugadores.filter(j => j.jugadorId !== jId);
      if (s.jugadores.length === 0) delete salasC4[cod];
      else {
        s.mensaje = jug.nombre + ' salió de la sala.';
        io.to('c4_' + cod).emit('c4_actualizar_estado', estadoPublicoC4(s));
      }
    }, 180000);
  });
});

// --- MOTOR MULTIJUGADOR PIEDRA, PAPEL O TIJERA ---
const salasPPT = {};

function genCodigoPPT() {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 4; i++) c += letras[Math.floor(Math.random() * letras.length)];
  return salasPPT[c] ? genCodigoPPT() : c;
}

function resolverPPT(j1, j2) {
  if (j1.jugada === j2.jugada) return 'empate';
  const gana = { piedra: 'tijera', papel: 'piedra', tijera: 'papel' };
  return gana[j1.jugada] === j2.jugada ? j1.jugadorId : j2.jugadorId;
}

function estadoPublicoPPT(s) {
  const reveladas = Boolean(s.resultado);
  return {
    codigo: s.codigo,
    resultado: s.resultado,
    mensaje: s.mensaje,
    jugadores: s.jugadores.map(j => ({
      id: j.jugadorId,
      nombre: j.nombre,
      puntos: j.puntos,
      listo: Boolean(j.jugada),
      jugada: reveladas ? j.jugada : null,
      conectado: j.conectado
    }))
  };
}

io.on('connection', (socket) => {
  socket.on('ppt_crear_bot', ({ nombre, jugadorId }) => {
    const codigo = genCodigoPPT();
    const jId = jugadorId || socket.id;
    salasPPT[codigo] = {
      codigo,
      resultado: null,
      mensaje: '¡Elige tu jugada contra el Bot!',
      jugadores: [
        {
          jugadorId: jId,
          socketId: socket.id,
          nombre: (nombre || 'Jugador 1').trim().slice(0, 16),
          puntos: 0,
          jugada: null,
          conectado: true,
          timerSalida: null
        },
        {
          jugadorId: 'bot_ppt',
          socketId: 'bot',
          nombre: '🤖 Bot',
          puntos: 0,
          jugada: null,
          conectado: true,
          esBot: true,
          timerSalida: null
        }
      ]
    };
    socket.join('ppt_' + codigo);
    socket.salaPPT = codigo;
    socket.jugadorIdPPT = jId;
    socket.emit('ppt_unido_sala', { codigo, miId: jId, estado: estadoPublicoPPT(salasPPT[codigo]) });
  });

  socket.on('ppt_crear_sala', ({ nombre, jugadorId }) => {
    const codigo = genCodigoPPT();
    const jId = jugadorId || socket.id;
    salasPPT[codigo] = {
      codigo,
      resultado: null,
      mensaje: 'Esperando al rival...',
      jugadores: [{
        jugadorId: jId,
        socketId: socket.id,
        nombre: (nombre || 'Jugador 1').trim().slice(0, 16),
        puntos: 0,
        jugada: null,
        conectado: true,
        timerSalida: null
      }]
    };
    socket.join('ppt_' + codigo);
    socket.salaPPT = codigo;
    socket.jugadorIdPPT = jId;
    socket.emit('ppt_unido_sala', { codigo, miId: jId, estado: estadoPublicoPPT(salasPPT[codigo]) });
  });

  socket.on('ppt_unirse_sala', ({ codigo, nombre, jugadorId }) => {
    const cod = (codigo || '').trim().toUpperCase();
    const s = salasPPT[cod];
    if (!s) return socket.emit('ppt_error_sala', 'La sala no existe o ya terminó.');

    const existente = jugadorId ? s.jugadores.find(j => j.jugadorId === jugadorId) : null;
    if (existente) {
      if (existente.timerSalida) clearTimeout(existente.timerSalida);
      existente.socketId = socket.id;
      existente.conectado = true;
      socket.join('ppt_' + cod);
      socket.salaPPT = cod;
      socket.jugadorIdPPT = existente.jugadorId;
      socket.emit('ppt_unido_sala', { codigo: cod, miId: existente.jugadorId, estado: estadoPublicoPPT(s) });
      io.to('ppt_' + cod).emit('ppt_actualizar_estado', estadoPublicoPPT(s));
      return;
    }

    if (s.jugadores.length >= 2) return socket.emit('ppt_error_sala', 'La sala ya está llena (2 jugadores).');

    const jId = jugadorId || socket.id;
    s.jugadores.push({
      jugadorId: jId,
      socketId: socket.id,
      nombre: (nombre || 'Jugador 2').trim().slice(0, 16),
      puntos: 0,
      jugada: null,
      conectado: true,
      timerSalida: null
    });
    s.mensaje = '¡Elijan su jugada en secreto!';
    socket.join('ppt_' + cod);
    socket.salaPPT = cod;
    socket.jugadorIdPPT = jId;
    socket.emit('ppt_unido_sala', { codigo: cod, miId: jId, estado: estadoPublicoPPT(s) });
    io.to('ppt_' + cod).emit('ppt_actualizar_estado', estadoPublicoPPT(s));
  });

  socket.on('ppt_elegir', ({ jugada }) => {
    const s = salasPPT[socket.salaPPT];
    if (!s || s.resultado || s.jugadores.length < 2) return;
    if (!['piedra', 'papel', 'tijera'].includes(jugada)) return;

    const jug = s.jugadores.find(j => j.jugadorId === socket.jugadorIdPPT);
    if (!jug || jug.jugada) return;

    jug.jugada = jugada;
    const botPPT = s.jugadores.find(j => j.esBot);
    if (botPPT && !botPPT.jugada) {
      const opciones = ['piedra', 'papel', 'tijera'];
      botPPT.jugada = opciones[Math.floor(Math.random() * 3)];
    }
    const [j1, j2] = s.jugadores;

    if (j1.jugada && j2.jugada) {
      const ganadorId = resolverPPT(j1, j2);
      s.resultado = ganadorId;
      if (ganadorId === 'empate') {
        s.mensaje = '🤝 ¡Empate! Ambos eligieron ' + j1.jugada + '.';
      } else {
        const ganador = s.jugadores.find(j => j.jugadorId === ganadorId);
        ganador.puntos++;
        s.mensaje = '🏆 ¡' + ganador.nombre + ' gana la ronda!';
      }
    } else {
      s.mensaje = jug.nombre + ' ya eligió. Esperando al rival...';
    }
    io.to('ppt_' + s.codigo).emit('ppt_actualizar_estado', estadoPublicoPPT(s));
  });

  socket.on('ppt_nueva_ronda', () => {
    const s = salasPPT[socket.salaPPT];
    if (!s || s.jugadores.length < 2) return;
    s.resultado = null;
    s.jugadores.forEach(j => { j.jugada = null; });
    s.mensaje = 'Nueva ronda: ¡elijan su jugada!';
    io.to('ppt_' + s.codigo).emit('ppt_actualizar_estado', estadoPublicoPPT(s));
  });

  socket.on('disconnect', () => {
    const cod = socket.salaPPT;
    const jId = socket.jugadorIdPPT;
    if (!cod || !salasPPT[cod]) return;
    const s = salasPPT[cod];
    const jug = s.jugadores.find(j => j.jugadorId === jId);
    if (!jug || jug.socketId !== socket.id) return;
    jug.conectado = false;
    io.to('ppt_' + cod).emit('ppt_actualizar_estado', estadoPublicoPPT(s));
    jug.timerSalida = setTimeout(() => {
      if (!salasPPT[cod]) return;
      s.jugadores = s.jugadores.filter(j => j.jugadorId !== jId);
      if (s.jugadores.length === 0) delete salasPPT[cod];
      else {
        s.mensaje = jug.nombre + ' salió de la sala.';
        io.to('ppt_' + cod).emit('ppt_actualizar_estado', estadoPublicoPPT(s));
      }
    }, 180000);
  });
});

// --- MOTOR MULTIJUGADOR 21 (BLACKJACK ENTRE AMIGOS) ---
const salasBJ = {};

function genCodigoBJ() {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 4; i++) c += letras[Math.floor(Math.random() * letras.length)];
  return salasBJ[c] ? genCodigoBJ() : c;
}

function crearBaraja() {
  const palos = ['♠', '♥', '♦', '♣'];
  const valores = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const mazo = [];
  for (const palo of palos) {
    for (const valor of valores) mazo.push({ valor, palo });
  }
  for (let i = mazo.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [mazo[i], mazo[j]] = [mazo[j], mazo[i]];
  }
  return mazo;
}

function calcularPuntos(mano) {
  let total = 0;
  let ases = 0;
  for (const c of mano) {
    if (c.valor === 'A') { total += 11; ases++; }
    else if (['K', 'Q', 'J'].includes(c.valor)) total += 10;
    else total += parseInt(c.valor, 10);
  }
  while (total > 21 && ases > 0) {
    total -= 10;
    ases--;
  }
  return total;
}

function repartirRondaBJ(s) {
  s.mazo = crearBaraja();
  s.terminada = false;
  s.turnoIdx = 0;
  s.jugadores.forEach(j => {
    j.mano = [s.mazo.pop(), s.mazo.pop()];
    j.puntosMano = calcularPuntos(j.mano);
    j.plantado = j.puntosMano === 21;
    j.pasado = false;
  });
  avanzarTurnoBJ(s, true);
}

function avanzarTurnoBJ(s, esInicio = false) {
  if (!esInicio) s.turnoIdx++;
  while (s.turnoIdx < s.jugadores.length && (s.jugadores[s.turnoIdx].plantado || s.jugadores[s.turnoIdx].pasado)) {
    s.turnoIdx++;
  }
  if (s.turnoIdx >= s.jugadores.length) {
    s.terminada = true;
    const validos = s.jugadores.filter(j => !j.pasado);
    if (validos.length === 0) {
      s.mensaje = '💥 ¡Todos se pasaron de 21! Nadie suma punto.';
    } else {
      const maxPts = Math.max(...validos.map(j => j.puntosMano));
      const ganadores = validos.filter(j => j.puntosMano === maxPts);
      ganadores.forEach(g => g.victorias++);
      if (ganadores.length === 1) {
        s.mensaje = '🏆 ¡' + ganadores[0].nombre + ' gana la ronda con ' + maxPts + ' puntos!';
      } else {
        s.mensaje = '🤝 ¡Empate con ' + maxPts + ' puntos entre ' + ganadores.map(g => g.nombre).join(' y ') + '!';
      }
    }
  } else {
    const act = s.jugadores[s.turnoIdx];
    s.mensaje = 'Turno de ' + act.nombre + ' (' + act.puntosMano + ' pts)';
  }
}

function estadoPublicoBJ(s, paraJugadorId) {
  return {
    codigo: s.codigo,
    iniciada: s.iniciada,
    terminada: s.terminada,
    turnoId: s.iniciada && !s.terminada && s.jugadores[s.turnoIdx] ? s.jugadores[s.turnoIdx].jugadorId : null,
    mensaje: s.mensaje,
    jugadores: s.jugadores.map(j => {
      const verTodo = s.terminada || j.jugadorId === paraJugadorId;
      return {
        id: j.jugadorId,
        nombre: j.nombre,
        victorias: j.victorias,
        plantado: j.plantado,
        pasado: j.pasado,
        conectado: j.conectado,
        puntosMano: verTodo ? j.puntosMano : null,
        mano: verTodo ? j.mano : [j.mano[0], { valor: '?', palo: '?' }]
      };
    })
  };
}

function emitirSalaBJ(s) {
  s.jugadores.forEach(j => {
    io.to(j.socketId).emit('bj_actualizar_estado', estadoPublicoBJ(s, j.jugadorId));
  });
}

io.on('connection', (socket) => {
  socket.on('bj_crear_sala', ({ nombre, jugadorId }) => {
    const codigo = genCodigoBJ();
    const jId = jugadorId || socket.id;
    salasBJ[codigo] = {
      codigo,
      iniciada: false,
      terminada: false,
      turnoIdx: 0,
      mazo: [],
      mensaje: 'Esperando jugadores (2 a 6)...',
      jugadores: [{
        jugadorId: jId,
        socketId: socket.id,
        nombre: (nombre || 'Jugador 1').trim().slice(0, 16),
        victorias: 0,
        mano: [],
        puntosMano: 0,
        plantado: false,
        pasado: false,
        conectado: true,
        timerSalida: null
      }]
    };
    socket.join('bj_' + codigo);
    socket.salaBJ = codigo;
    socket.jugadorIdBJ = jId;
    socket.emit('bj_unido_sala', { codigo, miId: jId, estado: estadoPublicoBJ(salasBJ[codigo], jId) });
  });

  socket.on('bj_unirse_sala', ({ codigo, nombre, jugadorId }) => {
    const cod = (codigo || '').trim().toUpperCase();
    const s = salasBJ[cod];
    if (!s) return socket.emit('bj_error_sala', 'La sala no existe o ya terminó.');

    const existente = jugadorId ? s.jugadores.find(j => j.jugadorId === jugadorId) : null;
    if (existente) {
      if (existente.timerSalida) clearTimeout(existente.timerSalida);
      existente.socketId = socket.id;
      existente.conectado = true;
      socket.join('bj_' + cod);
      socket.salaBJ = cod;
      socket.jugadorIdBJ = existente.jugadorId;
      socket.emit('bj_unido_sala', { codigo: cod, miId: existente.jugadorId, estado: estadoPublicoBJ(s, existente.jugadorId) });
      emitirSalaBJ(s);
      return;
    }

    if (s.iniciada) return socket.emit('bj_error_sala', 'La partida ya comenzó.');
    if (s.jugadores.length >= 6) return socket.emit('bj_error_sala', 'Sala llena (máximo 6 jugadores).');

    const jId = jugadorId || socket.id;
    s.jugadores.push({
      jugadorId: jId,
      socketId: socket.id,
      nombre: (nombre || ('Jugador ' + (s.jugadores.length + 1))).trim().slice(0, 16),
      victorias: 0,
      mano: [],
      puntosMano: 0,
      plantado: false,
      pasado: false,
      conectado: true,
      timerSalida: null
    });
    s.mensaje = 'Listos para repartir (' + s.jugadores.length + ' jugadores).';
    socket.join('bj_' + cod);
    socket.salaBJ = cod;
    socket.jugadorIdBJ = jId;
    socket.emit('bj_unido_sala', { codigo: cod, miId: jId, estado: estadoPublicoBJ(s, jId) });
    emitirSalaBJ(s);
  });

  function ejecutarTurnoBotBJ(s) {
    if (!s || !s.iniciada || s.terminada) return;
    const act = s.jugadores[s.turnoIdx];
    if (!act || !act.esBot) return;
    setTimeout(() => {
      if (!salasBJ[s.codigo] || s.terminada) return;
      const bot = s.jugadores[s.turnoIdx];
      if (!bot || !bot.esBot) return;
      while (bot.puntosMano < 17 && s.mazo.length > 0) {
        bot.mano.push(s.mazo.pop());
        bot.puntosMano = calcularPuntos(bot.mano);
      }
      if (bot.puntosMano > 21) {
        bot.pasado = true;
      } else {
        bot.plantado = true;
      }
      avanzarTurnoBJ(s, false);
      emitirSalaBJ(s);
    }, 600);
  }

  socket.on('bj_crear_bot', ({ nombre, jugadorId }) => {
    const codigo = genCodigoBJ();
    const jId = jugadorId || socket.id;
    salasBJ[codigo] = {
      codigo,
      iniciada: true,
      terminada: false,
      turnoIdx: 0,
      mazo: [],
      mensaje: 'Mesa contra el Bot',
      jugadores: [
        {
          jugadorId: jId,
          socketId: socket.id,
          nombre: (nombre || 'Jugador 1').trim().slice(0, 16),
          mano: [],
          puntosMano: 0,
          plantado: false,
          pasado: false,
          victorias: 0,
          conectado: true,
          timerSalida: null
        },
        {
          jugadorId: 'bot_bj',
          socketId: 'bot',
          nombre: '🤖 Bot',
          mano: [],
          puntosMano: 0,
          plantado: false,
          pasado: false,
          victorias: 0,
          conectado: true,
          esBot: true,
          timerSalida: null
        }
      ]
    };
    repartirRondaBJ(salasBJ[codigo]);
    socket.join('bj_' + codigo);
    socket.salaBJ = codigo;
    socket.jugadorIdBJ = jId;
    socket.emit('bj_unido_sala', { codigo, miId: jId, estado: estadoPublicoBJ(salasBJ[codigo], jId) });
    emitirSalaBJ(salasBJ[codigo]);
    ejecutarTurnoBotBJ(salasBJ[codigo]);
  });

  socket.on('bj_iniciar', () => {
    const s = salasBJ[socket.salaBJ];
    if (!s || s.jugadores[0].jugadorId !== socket.jugadorIdBJ || s.jugadores.length < 2) return;
    s.iniciada = true;
    repartirRondaBJ(s);
    emitirSalaBJ(s);
  });

  socket.on('bj_pedir', () => {
    const s = salasBJ[socket.salaBJ];
    if (!s || !s.iniciada || s.terminada) return;
    const act = s.jugadores[s.turnoIdx];
    if (!act || act.jugadorId !== socket.jugadorIdBJ) return;

    act.mano.push(s.mazo.pop());
    act.puntosMano = calcularPuntos(act.mano);

    if (act.puntosMano > 21) {
      act.pasado = true;
      s.mensaje = '💥 ' + act.nombre + ' se pasó con ' + act.puntosMano + '!';
      avanzarTurnoBJ(s, false);
    } else if (act.puntosMano === 21) {
      act.plantado = true;
      avanzarTurnoBJ(s, false);
    } else {
      s.mensaje = act.nombre + ' pidió carta (' + act.puntosMano + ' pts).';
    }
    emitirSalaBJ(s);
    ejecutarTurnoBotBJ(s);
  });

  socket.on('bj_plantarse', () => {
    const s = salasBJ[socket.salaBJ];
    if (!s || !s.iniciada || s.terminada) return;
    const act = s.jugadores[s.turnoIdx];
    if (!act || act.jugadorId !== socket.jugadorIdBJ) return;

    act.plantado = true;
    avanzarTurnoBJ(s, false);
    emitirSalaBJ(s);
    ejecutarTurnoBotBJ(s);
  });

  socket.on('bj_nueva_ronda', () => {
    const s = salasBJ[socket.salaBJ];
    if (!s || s.jugadores.length < 2) return;
    repartirRondaBJ(s);
    emitirSalaBJ(s);
    ejecutarTurnoBotBJ(s);
  });

  socket.on('disconnect', () => {
    const cod = socket.salaBJ;
    const jId = socket.jugadorIdBJ;
    if (!cod || !salasBJ[cod]) return;
    const s = salasBJ[cod];
    const jug = s.jugadores.find(j => j.jugadorId === jId);
    if (!jug || jug.socketId !== socket.id) return;
    jug.conectado = false;
    emitirSalaBJ(s);
    jug.timerSalida = setTimeout(() => {
      if (!salasBJ[cod]) return;
      s.jugadores = s.jugadores.filter(j => j.jugadorId !== jId);
      if (s.jugadores.length === 0) delete salasBJ[cod];
      else {
        if (s.turnoIdx >= s.jugadores.length) s.turnoIdx = 0;
        s.mensaje = jug.nombre + ' salió de la mesa.';
        emitirSalaBJ(s);
      }
    }, 180000);
  });

  // --- PANEL DE ADMINISTRACION ---
  const ADMIN_CLAVE = process.env.ADMIN_CLAVE || "Admin507!";

  socket.on("admin_datos", ({ clave }) => {
    if (clave !== ADMIN_CLAVE) return socket.emit("admin_error", "Clave incorrecta");

    const mapas = [
      { key: "ludo", nombre: "India (Ludo)", obj: salas },
      { key: "xo", nombre: "X y 0", obj: salasXO },
      { key: "c4", nombre: "Conecta 4", obj: salasC4 },
      { key: "ppt", nombre: "Piedra Papel Tijera", obj: salasPPT },
      { key: "bj", nombre: "21 Blackjack", obj: salasBJ }
    ];

    const listaSalas = [];
    const porJuego = { ludo: 0, xo: 0, c4: 0, ppt: 0, bj: 0 };
    let totalJugadoresEnSalas = 0;

    mapas.forEach(m => {
      Object.values(m.obj).forEach(s => {
        const jugs = (s.jugadores || []).map(j => ({
          nombre: j.nombre || "Jugador",
          conectado: j.conectado !== false
        }));
        porJuego[m.key] += jugs.length;
        totalJugadoresEnSalas += jugs.length;
        listaSalas.push({
          juegoKey: m.key,
          juegoNombre: m.nombre,
          codigo: s.codigo,
          estado: s.ganador ? "Finalizada" : (s.iniciada ? "En curso" : "En espera"),
          jugadores: jugs
        });
      });
    });

    socket.emit("admin_respuesta", {
      socketsConectados: io.engine.clientsCount,
      totalJugadoresEnSalas,
      porJuego,
      salas: listaSalas
    });
  });

  socket.on("admin_cerrar_sala", ({ clave, juego, codigo }) => {
    if (clave !== ADMIN_CLAVE) return;
    const dic = { ludo: salas, xo: salasXO, c4: salasC4, ppt: salasPPT, bj: salasBJ }[juego];
    if (dic && dic[codigo]) {
      delete dic[codigo];
      io.to(codigo).emit("error_sala", "La sala fue cerrada por el administrador.");
    }
  });
});

server.listen(3002, () => console.log('Servidor India (Ludo) con reconexion en puerto 3002'));
