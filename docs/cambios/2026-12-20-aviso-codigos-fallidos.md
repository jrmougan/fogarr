# Aviso al titular por códigos de segundo factor fallidos

- **Estado:** aplicado (PR #79)

## Por qué

Quien ya sabe la contraseña de alguien llega al segundo paso y puede probar códigos despacio,
por debajo del bloqueo, sin que el titular se entere. El usuario decidió el 2026-12-20 avisarle
en su bandeja y recomendarle que cambie la contraseña.

## RF afectados

- `RF-NUC-15`: el aviso, que la especificación dejaba sin cifras, se precisa en `docs/spec/01-nucleo.md`.
- `RF-NUC-90`: el enlace de un aviso de la cuenta es una ruta `/account/…`.
- `RF-NUC-91`: este aviso viaja siempre con el texto genérico, también con `FOGARR_PUSH_CONTENT=full`.

## Alcance

- **Qué cuenta**: cada código del segundo paso, TOTP o de recuperación, que el servidor comprueba
  y rechaza. Un 429 o un reto caducado no cuentan: ahí no se ha probado nada. Cada fallo es una
  fila de `core_security_event` (`twoFactor.codeFailed`), sin IP ni código.
- **Cuándo avisa**: 10 fallos en 30 días, y como mucho un aviso cada 7. Tras un aviso se cuenta
  de nuevo desde cero. Las cifras están solo en `core/auth/two-factor/failure-alert.ts`.
- **Dónde llega**: al hogar `PERSONAL`, con `notifyFrom`; nadie más lo ve. Enlaza con
  `/account/security`, que no es de ningún hogar: `pathOf` admite ahora destinos de la cuenta.
- **Sin hogar personal** (toda cuenta nace con uno): queda en el historial y en el registro.
- **Aparte del inicio de sesión**: la respuesta no espera al aviso y un error solo se registra;
  el aviso sale entonces con el fallo siguiente. Se atienden de uno en uno, para que muchos
  fallos simultáneos no agoten las conexiones a la base de datos.
- **Limpieza**: los fallos anotados se borran a los 90 días.
- Sin migración ni cambios en el contrato.

## Por qué esas cifras

- **10** es lo que ya bloquea la cuenta si son seguidos. Un despiste son dos o tres, y un reto
  no admite más de 5.
- **30 días** descubre el goteo. Cada código acierta con una probabilidad de unas 3 en un millón
  (tres intervalos válidos); quien no pase de 9 al mes tiene un 0,03 % al año.
- **Un inicio de sesión correcto no pone el contador a cero**: si no, el atacante se escondería
  entre los del titular.
- **7 días** entre avisos recuerda un ataque que sigue sin llenar la bandeja.

## Decisiones conservadoras

1. Quien se equivoca 10 veces en un mes recibe el aviso aunque fuera él; el texto dice «si no
   has sido tú».
2. El aviso no bloquea nada ni cierra sesiones.
3. Se dice el umbral («al menos 10»), no el número exacto ni cuándo fue.

## Fuera de alcance

- El correo: será un canal más de `notifyFrom` (RF-NUC-92).
- Códigos fallidos al desactivar el segundo factor o regenerar los códigos: exigen una sesión
  abierta y tienen su propio límite.
- Enseñar el historial de seguridad.
- La aplicación: ya enseña el aviso en la bandeja, pero sin enlace, porque la seguridad de la
  cuenta está solo en la web.

## Tareas

- [x] Anotar los fallos, umbral, cadencia y aviso
- [x] Destino de la cuenta en la bandeja y push siempre genérico
- [x] Limpieza
- [x] Pruebas de integración y e2e
- [x] Revisión de seguridad independiente
- [x] Texto en `docs/spec/01-nucleo.md` (RF-NUC-15, RF-NUC-90, RF-NUC-91 c, `core_security_event` y la limpieza)

## Verificación

- `two-factor.int.test.ts`: umbral, goteo lento, cadencia, simultaneidad, cuenta sin hogar
  personal, fallo al avisar y retención. `push.int.test.ts`: texto genérico.
- `two-factor.spec.ts` (e2e): el aviso aparece y lleva a Seguridad.
