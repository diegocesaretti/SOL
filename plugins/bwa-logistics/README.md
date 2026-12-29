# BWA Logistics — plugin SOL 1.0.2

Plugin nativo SOL, manifiesto schemaVersion 2, runtime Node, sin dependencias externas.
Instalar **BWA-Logistics.solplugin** en la pantalla de administración de plugins de SOL (`/v1/inputs/plugins/ui` o acceso Plugins/Servicios del menú). Revisar permisos y autorizar la instalación como propietario. Si no arranca automáticamente, iniciar el plugin desde allí.

En Configuración del plugin, completar:
- Ambiente de pruebas o producción (Correo emite credenciales distintas para cada uno).
- Usuario y clave API de Correo Argentino.
- Email y contraseña de MiCorreo, o Customer ID ya validado para ese ambiente.
- CP origen: 5980. La tarifa depende de la sucursal vinculada a la cuenta.
- Permitir importar: apagado por defecto. Activar solo después de probar.
- Puerto local: 8787 (cambiar solo si ocupado).

Abrir en el HTPC http://127.0.0.1:8787 y en Conexión pulsar Probar conexión. El panel solo escucha loopback, no se expone a LAN ni internet. No deja claves o JWT en el HTML. Las claves se obtienen de las settings secret de SOL. El JWT se mantiene en memoria y se renueva. Las herramientas MCP se registran con SOL como privadas; importación requiere scope actions y confirmación explícita.

El panel incluye cotización, multiproducto, cálculo de apilamiento, favoritos en el navegador, seguimiento, sucursales, importación e historial local (fecha, ambiente, operación e ID de orden, sin nombres ni direcciones). El historial usa plugin-data. El proveedor puede devolver únicamente los servicios disponibles. No incluye pagos ni etiquetas.

Pruebas: `node test.mjs` usa únicamente un proveedor simulado. Para pruebas reales ingresar credenciales de test. No se ha importado ninguna orden real con este paquete. No repetir automáticamente una importación que haya quedado sin respuesta; verificar MiCorreo antes.

Desinstalar desde el gestor de plugins de SOL. El panel es propio del plugin, no modifica el código ni la interfaz central de SOL.
## Diagnóstico

`configured` y `accountConfigured` solo indican presencia de datos. `bwa_logistics_status` con `probe=true` valida ambos accesos. Si `/users/validate` responde HTTP 406, verificar el email y la contraseña de la cuenta MiCorreo correspondiente al ambiente; las credenciales API son independientes. No publicar ni registrar credenciales, tokens o IDs de clientes. El panel informa el endpoint y un mensaje del proveedor con redacción de secretos.

Las herramientas MCP de sucursales devuelven resultados resumidos y paginados; el panel conserva el listado completo.
