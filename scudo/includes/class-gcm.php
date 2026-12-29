<?php
/**
 * Google Consent Mode v2.
 *
 * Inietta lo snippet di default "denied" nel <head> PRIMA di qualsiasi tag Google.
 * Il JS del banner si occupa dell'update dopo il consenso.
 */

defined( 'ABSPATH' ) || exit;

class Scudo_GCM {

    public static function init(): void {
        $options = scudo_options();
        if ( empty( $options['gcm_enabled'] ) ) {
            return;
        }

        // Priorità 1: deve essere il primo script nel <head>
        add_action( 'wp_head', [ __CLASS__, 'render_default_consent' ], 1 );
    }

    /**
     * Stato iniziale: tutto negato, per chiunque. Lo stato concesso da chi ha già
     * accettato lo ripristina banner.js, prima di sbloccare gli script: scritto qui
     * finirebbe nella cache di pagina e varrebbe anche per chi non ha scelto.
     */
    public static function render_default_consent(): void {
        ?>
<script data-gdpr-category="necessary">
window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}
gtag('consent','default',{
'ad_storage':'denied',
'ad_user_data':'denied',
'ad_personalization':'denied',
'analytics_storage':'denied',
'functionality_storage':'denied',
'personalization_storage':'denied',
'security_storage':'granted',
'wait_for_update':500
});
</script>
        <?php
    }
}
