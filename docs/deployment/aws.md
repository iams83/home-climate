# Checklist: AWS dev/main

[Índice](README.md) · [Arquitectura y operación AWS](../aws.md)

Los recursos con `provider: none` se omiten de foundation, catálogo y permisos; sus pasos de aceptación no se aplican. Sin base de datos, auth también debe ser `none`. El frontend conserva su bucket S3. [Recursos opcionales](../configuracion.md#recursos-opcionales).

El destino usa Lambda Docker **linux/amd64**, frontend S3 privado/CloudFront, Secrets Manager y API `/api` bajo el mismo dominio. DynamoDB, el bucket S3 de ficheros y Cognito se crean si se habilitan en el perfil. Cada rama dev/main tiene plataforma, pipeline, imágenes y datos propios; cuenta/región, zona DNS y toolkit CDK se comparten. La evidencia de cada publicación está en [estado](../estado.md).

Este checklist describe los comandos existentes. El [proceso diseñado para el launcher](../aws.md#diseño-del-proceso-aws-del-launcher), en implementación incremental, coordinará el aprovisionamiento de todos los recursos propios, incluidos ambos CodePipeline, y conservará la publicación automática desde dev/main. Añadirá [Desmantelamiento](../aws.md#desmantelamiento) por entorno, con inventario y elección entre conservar o eliminar datos; no hay todavía un comando de retirada del proyecto. Preparar los dos entornos no implica publicarlos simultáneamente. Se recomienda aceptar dev primero; para trabajar directamente en main, selecciona ese entorno y su rama remota. El launcher ya ejecuta validación de configuración, herramientas locales, identidad STS, Git/rama remota, DNS/bootstrap y revisión de pruebas/síntesis/diff con el perfil CLI/SSO seleccionado. También [crea o actualiza platform](../aws.md#crear-o-actualizar-la-plataforma) desde el ensamblado revisado tras confirmación y conserva su trabajo para consultarlo por ID. La coordinación posterior del pipeline y los secretos sigue pendiente.

## Preparación — una vez por proyecto/cuenta

- [ ] Personalizar el fork (hasta 27 caracteres), disponer de commits y ramas `dev` y `main` en el repositorio GitHub elegido.
- [ ] Completar `product/config/destinations/aws.yaml`: cuenta, región, zona Route 53 existente, hostedZoneId, propietario/repositorio y conexión Git opcional. Los marcadores iniciales no permiten desplegar.
- [ ] Revisar `product/config/deployments/{dev,main}/aws.yaml`: URL desde `project.name` y zona, `https://<proyecto>-dev.<zona>` y `https://<proyecto>.<zona>`, con montaje en raíz.
- [ ] Ejecutar **Comprobar DNS y bootstrap CDK** en el launcher y confirmar toolkit CDK estándar en la región principal y `us-east-1` para ACM. Si falta, prepararlo como tarea de administración de cuenta siguiendo el [bootstrap oficial](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html); los scripts del proyecto no lo crean.
- [ ] Preparar AWS CLI y una identidad autorizada mediante perfil/SSO desde una terminal privada. No copiar credenciales a YAML/Git. Para construcción manual de imágenes: Docker linux/amd64 y ECR; el flujo habitual las construye en CodeBuild.
- [ ] Instalar y revisar síntesis/pruebas desde un clon local, sin seleccionar YAML privado ni catálogo real:

  ```powershell
  npm.cmd ci
  npm.cmd ci --prefix utils/deploy-assistant
  Remove-Item Env:APP_REVISION -ErrorAction SilentlyContinue
  Remove-Item Env:WEB_TEMPLATE_PRIVATE_CONFIG -ErrorAction SilentlyContinue
  $env:WEB_TEMPLATE_DESTINATION = 'local'
  $env:WEB_TEMPLATE_ENVIRONMENT = 'dev'
  $env:APP_REVISION = (git rev-parse HEAD).Trim()
  npm.cmd run check
  npm.cmd run aws:synth
  $env:WEB_TEMPLATE_ENVIRONMENT = 'main'
  npm.cmd run check
  npm.cmd run aws:synth
  ```

  Usar un commit limpio (`git status --short`) antes de asignar el SHA. Mantener `APP_REVISION` durante cada check. El perfil local sirve para construir/verificar sin catálogo AWS; `aws:synth` selecciona la infraestructura AWS por sí mismo. La síntesis no despliega ni acredita IAM efectivo.

- [ ] Revisar los cuatro stacks por entorno en `.generated/<entorno>/aws/all/`: platform, foundation, certificate, application. Guardar configuración/código en Git y subir a la rama correspondiente.

## Primera publicación — primero dev

- [ ] En el launcher, empezar por **Comprobar Git y rama remota**, confirmar la continuación si hay cambios locales, completar la revisión y confirmar **Crear la plataforma**. La plataforma puede usar fuentes locales SHA-dirty aceptadas; el pipeline publica el commit remoto sin incluirlas. Consultar su estado hasta que CloudFormation termine correctamente; no repetir un envío por perder la respuesta. Para la vía manual, con credenciales privadas y la configuración pública preparada:

  ```powershell
  $env:WEB_TEMPLATE_ENVIRONMENT = 'dev'
  npm.cmd run aws:platform
  ```

  Este comando escribe en AWS y puede iniciar el pipeline. No equivale a `aws:synth`.

- [ ] Si la conexión se creó nueva, autorizar GitHub/repo en CodeConnections y esperar `AVAILABLE`. Ver [conexión oficial GitHub](https://docs.aws.amazon.com/codepipeline/latest/userguide/connections-github.html). Reintentar el pipeline si Source falló mientras estaba pendiente.
- [ ] Esperar **Source → Tools → Foundation → Application → Publish**. Tools prepara/verifica ECR; Foundation crea recursos/certificado/catálogo; Application ejecuta check y construye imagen/frontend; Publish despliega y sincroniza, espera invalidación y smoke.
- [ ] Cuando Foundation cree el recurso de Secrets Manager, preparar en privado el [diccionario de la aplicación](../aws.md#api-e-identidad), incluida `global.demo.signingKey` si se usa la demo.
- [ ] Comprobar que el pipeline obtiene un checkout Git con `HEAD` igual al SHA de la ejecución y que imagen, `build-metadata.json`, HTML y health llevan esa revisión. En un fork, el historial debe contener `acceptedRevision`. Actualizar `platform` en instalaciones existentes para activar el checkout con historial y sus permisos.
- [ ] Confirmar DNS/HTTPS, `/api/health`, `/api/docs`, `/api/openapi.json` y frontend. Exigir la revisión desde local:

  ```powershell
  npm.cmd run smoke -- https://mi-proyecto-dev.example.com mi-proyecto dev SHA_COMPLETO_PUBLICADO
  ```

- [ ] Probar registro/login/logout con el proveedor configurado, nota, fichero, HMAC, persistencia y permisos IAM con los servicios reales.
- [ ] Tras aceptar dev, repetir preparación de platform/conexión/publicación con `WEB_TEMPLATE_ENVIRONMENT=main` y rama main. Verificar recursos/usuarios/datos/imágenes separados y coexistencia de proyectos; registrar resultados propios en `product/docs/`.

## Cada actualización y recuperación

- [ ] Si cambia una referencia, preparar el nombre vigente en el diccionario de Secrets Manager antes de publicar la revisión que lo consume.
- [ ] Guardar y subir un commit a la rama dev/main elegida; seguir su pipeline hasta Publish y smoke. No hay despliegues PR ni previews. El SHA procede de Source, no de tu variable local.
- [ ] Si cambia la plataforma, sus permisos IAM o la versión de herramientas seleccionada, actualizar `aws:platform` expresamente para cada entorno afectado según [permisos y recuperación](../aws.md#permisos-recuperación-y-retirada). Al modificar el Dockerfile de herramientas, incrementar `toolsVersion` si la imagen ya se publicó con ese tag inmutable.
- [ ] Verificar revisión y flujo privado tras publicar. Si la publicación se interrumpe entre backend/frontend, completar o recuperar ambas partes antes de aceptarla.
- [ ] Conservar imagen SHA y artefacto frontend compatible para rollback; revisar antes cambios de infraestructura/datos y seguir [recuperación AWS](../aws.md#permisos-recuperación-y-retirada). Los recursos Retain requieren importación/reconciliación si se retiran sus stacks.

La vía inicial recomendada es CodePipeline. `npm run release` no sube imágenes ni genera `build-metadata.json`; `aws:deploy` tampoco construye esos artefactos. Para una publicación manual, preparar las mismas entradas de `scripts/pipeline-build.mjs backend` y `WEB_TEMPLATE_BUILD_ARTIFACT` conforme a la [guía AWS](../aws.md#comandos).
