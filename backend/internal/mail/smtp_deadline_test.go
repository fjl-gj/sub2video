package mail

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/smtp"
	"strings"
	"testing"
	"time"
)

// The pipe completes a real TLS handshake but never connects to an external
// mail server. The same post-handshake helper is used by implicit TLS and SMTP.
func smtpTestTLSPipe(t *testing.T, serve func(*tls.Conn) error) *tls.Conn {
	t.Helper()
	privateKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1), DNSNames: []string{"localhost"},
		NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &privateKey.PublicKey, privateKey)
	if err != nil {
		t.Fatal(err)
	}
	certificate, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(certificate)
	clientPipe, serverPipe := net.Pipe()
	client := tls.Client(clientPipe, &tls.Config{ServerName: "localhost", RootCAs: roots, MinVersion: tls.VersionTLS12})
	server := tls.Server(serverPipe, &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: privateKey}}, MinVersion: tls.VersionTLS12})
	done := make(chan error, 1)
	go func() {
		defer server.Close()
		if err := server.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
			done <- err
			return
		}
		if err := server.Handshake(); err != nil {
			done <- err
			return
		}
		done <- serve(server)
	}()
	t.Cleanup(func() {
		_ = client.Close()
		select {
		case err := <-done:
			if err != nil {
				t.Errorf("local SMTP stub: %v", err)
			}
		case <-time.After(3 * time.Second):
			t.Error("local SMTP stub did not stop after connection close")
		}
	})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := client.HandshakeContext(ctx); err != nil {
		t.Fatal(err)
	}
	return client
}

func waitSMTPTestClose(reader *bufio.Reader) error {
	_, err := reader.ReadByte()
	if !errors.Is(err, io.EOF) {
		return fmt.Errorf("client connection was not closed: %w", err)
	}
	return nil
}

func TestSMTPDeadlineBoundsTLSGreetingAndCommands(t *testing.T) {
	for _, stage := range []string{"greeting", "auth", "data"} {
		t.Run(stage, func(t *testing.T) {
			conn := smtpTestTLSPipe(t, func(server *tls.Conn) error {
				reader := bufio.NewReader(server)
				if stage == "greeting" {
					return waitSMTPTestClose(reader)
				}
				if _, err := io.WriteString(server, "220 localhost ESMTP\r\n"); err != nil {
					return err
				}
				for {
					line, err := reader.ReadString('\n')
					if err != nil {
						return err
					}
					response := "250 OK\r\n"
					switch {
					case strings.HasPrefix(line, "EHLO"):
						response = "250-localhost\r\n250 AUTH PLAIN\r\n"
					case stage == "auth" && strings.HasPrefix(line, "AUTH"):
						return waitSMTPTestClose(reader)
					case stage == "data" && strings.HasPrefix(line, "DATA"):
						if _, err := io.WriteString(server, "354 Send message\r\n"); err != nil {
							return err
						}
						for {
							body, err := reader.ReadString('\n')
							if err != nil {
								return err
							}
							if body == ".\r\n" {
								return waitSMTPTestClose(reader)
							}
						}
					}
					if _, err := io.WriteString(server, response); err != nil {
						return err
					}
				}
			})
			started := time.Now()
			client, err := smtpClientWithDeadline(conn, "localhost", started.Add(150*time.Millisecond))
			if stage != "greeting" {
				if err != nil {
					t.Fatalf("SMTP greeting failed: %v", err)
				}
				defer client.Close()
				if stage == "auth" {
					err = client.Auth(smtp.PlainAuth("", "sender", "password", "localhost"))
				} else {
					if err = client.Mail("sender@example.test"); err != nil {
						t.Fatal(err)
					}
					if err = client.Rcpt("recipient@example.test"); err != nil {
						t.Fatal(err)
					}
					writer, writeErr := client.Data()
					if writeErr != nil {
						t.Fatal(writeErr)
					}
					if _, writeErr = io.WriteString(writer, "Subject: Deadline test\r\n\r\nLocal test\r\n"); writeErr != nil {
						t.Fatal(writeErr)
					}
					err = writer.Close()
				}
			}
			var timeout net.Error
			if !errors.As(err, &timeout) || !timeout.Timeout() {
				t.Fatalf("stalled %s did not time out: %v", stage, err)
			}
			if time.Since(started) > time.Second {
				t.Fatalf("stalled %s exceeded bounded test deadline", stage)
			}
		})
	}
}

type smtpDeadlineFailureConn struct{ net.Conn }

func (smtpDeadlineFailureConn) SetDeadline(time.Time) error { return errors.New("deadline failure") }

func TestSMTPDeadlineSetupFailureClosesConnection(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	if err := server.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, err := smtpClientWithDeadline(smtpDeadlineFailureConn{client}, "localhost", time.Now().Add(time.Second)); err == nil {
		t.Fatal("connection accepted without its deadline")
	}
	if err := waitSMTPTestClose(bufio.NewReader(server)); err != nil {
		t.Fatal(err)
	}
}
