# Deye Cloud — SOL plugin

Plugin de monitoreo, exclusivamente de lectura, para Deye Open MCP. Independiente de Home Assistant, que puede seguir usando Deye Cloud o el acceso local.

- Endpoint oficial fijo: `https://developer.deyecloud.com/openmcp/mcp` (Streamable HTTP).
- Permiso SOL `mcp.register`, herramientas privadas y scope `read`.
- Herramientas: estado, estaciones, snapshot/potencias, dispositivos, métricas, energías diarias, diagnóstico.
- No expone las herramientas de token, control, configuración, escritura ni un proxy de API arbitrario. Ni las credenciales, ni los tokens se devuelven por MCP.
- No realiza polling periódico a Deye; consulta únicamente a pedido, para preservar cuota. Datos cloud con posible retraso; no usar para decisiones de seguridad eléctrica ni automatizaciones de respuesta rápida.

## Instalación y configuración

Empaquetar la carpeta con `sol-plugin.json` en la raíz del ZIP (extensión `.solplugin`) e instalar desde SOL → Servicios. Configurar desde la UI de SOL: región (Americas/EMEA/India), App ID, App Secret, email y contraseña de Deye Cloud. Crear la aplicación en https://developer.deyecloud.com/ con permisos de monitoreo de estaciones y dispositivos; no habilitar permisos de control para este plugin. Los secretos se introducen en los settings de tipo `secret`, nunca en GitHub, logs, archivos de configuración versionados o mensajes MCP. El ID de estación es opcional si la cuenta tiene una sola estación.

Verificar `deye_cloud_status` con `probe=true`, luego `deye_cloud_stations` y `deye_cloud_station_snapshot`. El estado `configured` indica presencia de los cuatro campos, no autenticación exitosa; la consulta de estaciones confirma la autenticación. No se escriben datos en Deye.

## Pruebas

`node --test plugins/deye-cloud/test/*.test.mjs`

Las pruebas unitarias simulan MCP mediante Streamable HTTP, sesiones, token en memoria y redacción. No requieren credenciales.
