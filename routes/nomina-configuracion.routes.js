const express = require('express');
const path = require('path');
const { proteger, soloAdminGeneral } = require('../middlewares/auth');

const router = express.Router();

router.get('/nomina/configuracion', proteger, soloAdminGeneral, (req, res) => {
    res.sendFile(
        path.join(__dirname, '..', 'public', 'nomina-configuracion.html')
    );
});

module.exports = router;