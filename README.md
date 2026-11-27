# PC 3.5 — Monitor en Tiempo Real

Dashboard público de observabilidad de la plataforma conversacional de la **Práctica 3.5 — Monitor en Tiempo Real** (materia: Inteligencia Artificial). Interfaz tipo *bento grid* con estética neo-brutalista, hecha con HTML, CSS y JavaScript vanilla, sin dependencias ni paso de build.

Consume datos agregados por **REST** y eventos en vivo por **WebSocket**, ambos servidos por AWS API Gateway y respaldados por Lambda + RDS MySQL.

## Características

- **Indicadores globales** (`/monitor/stats`): conversaciones, mensajes, temas y actividad de las últimas 24 h.
- **Gráfica de actividad** de las últimas 24 horas (barras por fecha).
- **Distribución por tema** con barras proporcionales.
- **Stream WebSocket en vivo** con reconexión automática, *heartbeat* cada 4 minutos y refresco de métricas con *debounce* al recibir eventos.
- **Conversaciones recientes** con filtro por tema y tabla paginada (20 por página).
- **Inspector de hilo**: modal con el historial de mensajes de una conversación.
- **Tema claro, oscuro o automático** según `prefers-color-scheme`, con botón para alternar y preferencia persistida en `localStorage` (clave `pc35-theme`, compartida con el chat).
- **Navbar** con enlaces a cada sección y **footer** con los datos del proyecto.
- **Favicon** propio, `theme-color` dinámico y diseño responsive.

## Estructura

```text
index.html   Estructura del dashboard (navbar, tarjetas, modal y footer)
styles.css   Layout bento, componentes, responsive y temas claro/oscuro
app.js       Lógica de datos REST, WebSocket, render y tema
favicon.svg  Icono del sitio
```

## Ejecutar en local

No requiere instalación ni compilación; solo sirve la carpeta como sitio estático:

```bash
python -m http.server 8000
# o también: npx serve .
```

Abre http://localhost:8000 en el navegador.

> Si abres `index.html` directamente con `file://`, algunos navegadores bloquean las peticiones a la API. Usa un servidor local.

## Configuración

Los endpoints están definidos al inicio de `app.js`:

```js
const HTTP_API_BASE = "https://dns1duwbgc.execute-api.us-east-1.amazonaws.com";
const WS_URL = "wss://26ko2hchu5.execute-api.us-east-1.amazonaws.com/prod";
```

Son endpoints públicos de **solo lectura**; el frontend no contiene credenciales. La base de datos y las claves viven en AWS y n8n.

### Endpoints REST

| Endpoint | Uso |
| --- | --- |
| `GET /monitor/stats` | KPIs globales y actividad de las últimas 24 h. |
| `GET /monitor/topics` | Temas con su total de conversaciones/mensajes. |
| `GET /monitor/conversations?limit=20&offset=0[&tema_id=]` | Conversaciones recientes, filtrables por tema. |
| `GET /monitor/conversations/{id}/messages?limit=50` | Historial de mensajes de una conversación. |

### Respuestas esperadas

Todas las respuestas REST incluyen `ok: true` o, en caso de error, `ok: false` con `error`.

- **Stats:** `stats` (objeto clave-valor), `actividad_24h` (arreglo de filas con fecha y conteo).
- **Topics:** `topics` con `id`, `nombre`/`clave` y `total_mensajes` o `total_conversaciones`.
- **Conversations:** `conversations` con `id`, `titulo`, `tema_nombre`/`tema`, `estado`, `total_mensajes` y `actualizada_en`/`creada_en`.
- **Messages:** `messages` con `rol` (`user` / `assistant`), `contenido`, `estado` y `creado_en`.

### Eventos WebSocket

Los eventos los publica n8n Cloud a través de las Lambdas `pc35-ws` y `pc35-ws-notify`. El formato es JSON y puede incluir:

```json
{
  "evento": "nueva_conversacion",
  "conversacion_id": "uuid"
}
```

Cualquier evento recibido dispara un refresco de las métricas (con *debounce* de 450 ms). El frontend envía `{"action":"ping"}` cada 4 minutos para mantener viva la conexión.

## Arquitectura de datos

```text
n8n Cloud ──► AWS Lambda ──► RDS MySQL
    │              │
    │              └──► HTTP API Gateway (dns1duwbgc) ──► este dashboard (REST)
    └──► WebSocket API Gateway (26ko2hchu5) ──► este dashboard (tiempo real)
```

- **REST:** API Gateway HTTP + Lambda `pc35-data` + RDS MySQL.
- **Tiempo real:** API Gateway WebSocket + Lambdas `pc35-ws` y `pc35-ws-notify`.
- **Chat asociado:** https://neffex010.github.io/pc35-chat/

## Publicación

Sitio estático listo para publicarse con **GitHub Pages** desde la rama `main` (aún no publicado).

## Seguridad y alcance

- El dashboard es de **solo lectura** y no expone datos personales: muestra títulos, temas, estados y conteos agregados.
- No hay autenticación en el frontend; la protección real depende de las políticas de API Gateway y del alcance de los endpoints.

## Autor

**Luis Enrique** — Práctica 3.5 · Monitor en Tiempo Real — Inteligencia Artificial
